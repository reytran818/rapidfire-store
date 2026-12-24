import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import type { Db } from "../../search/db"
import { Migration20261203120000 } from "../../../modules/visitor-tracking/migrations/Migration20261203120000"
import {
  enqueueIpLookup,
  type Fetcher,
  LOOKUP_DEADLINE_MS,
  resetIpInfoMemory,
  runIpEnrichment,
  saveHealth,
  tokenFingerprint,
  usage,
} from "../ip-info"

// Review events-pipeline-3, findings 4 and 5, against the real SQL in an in-process Postgres (PGlite) with fake
// timers. Synthetic addresses only; no real call is made.

const TOKEN = "tok_TEST_0123456789"
const T0 = new Date("2026-12-03T12:00:50Z")

let pg: PGlite
let db: Db

// Only the boot gets the PGlite limit; the setup after it keeps its own.
beforeAll(async () => {
  pg = await newPGlite()
  await pg.waitReady
}, PGLITE_TIMEOUT_MS)
beforeAll(async () => {
  await pg.exec(`create table visitor_event (id text, ip_key text, deleted_at timestamptz); create table visitor (id text, ip_key text, deleted_at timestamptz)`)
  const migration = new Migration20261203120000({} as never, {} as never)
  await migration.up()
  for (const sql of migration.getQueries()) if (/ip_info|ip_lookup/.test(String(sql))) await pg.exec(String(sql))
  const raw: Db["raw"] = async (sql, bindings = []) => {
    let n = 0
    return pg.query(sql.replace(/\?/g, () => `$${++n}`), [...bindings])
  }
  db = { raw, transaction: async (work) => work(db) }
}, 180_000)
afterAll(async () => {
  await pg?.close()
}, 60_000)

// The tests share one database, one address and the module's run state. When a test times out (a loaded machine),
// Jest starts the next test while the old test body keeps running: its next lookup and its setSystemTime calls then
// land in the new test (seen as `attempts: 2` where 0 is expected). Each test therefore owns a generation: once it
// ends, its remaining drive() calls throw instead of touching the shared state, and afterEach waits for a run it
// left in flight before the next test clears the tables.
let generation = 0
let pending: Promise<unknown> | null = null

beforeEach(async () => {
  resetIpInfoMemory()
  await pg.exec(`delete from ip_info; delete from ip_lookup_usage; delete from ip_lookup_health;`)
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] })
  jest.setSystemTime(T0)
})
afterEach(async () => {
  generation++
  const left = pending
  pending = null
  if (left) {
    let settled = false
    void left.then(
      () => (settled = true),
      () => (settled = true)
    )
    for (let i = 0; i < 400 && !settled; i++) await jest.advanceTimersByTimeAsync(250)
  }
  jest.useRealTimers()
})

const charged = async () => Number((await pg.query<{ n: number }>(`select coalesce(sum(lookups), 0)::int as n from ip_lookup_usage`)).rows[0].n)
const row = async (key: string) => (await pg.query<Record<string, unknown>>(`select * from ip_info where ip_key = $1`, [key])).rows[0]

const DRIVE_STEP_MS = 250
/** 50 s of fake time, the bound the suite had before the generation fence: a run needs at most a few deadlines. */
const DRIVE_MAX_STEPS = 200

/** Runs to completion while advancing the fake clock, so deadlines and retry pauses pass without real waiting. */
async function drive<T>(start: () => Promise<T>): Promise<T> {
  const mine = generation
  const owned = () => {
    if (generation !== mine) throw new Error("this test already ended (timed out); its remaining steps are not run")
  }
  owned()
  let done = false
  const promise = start()
  pending = promise
  const out = promise.finally(() => {
    done = true
    if (pending === promise) pending = null
  })
  // When the cap or the generation check throws below, `out` is never returned; a later rejection of the abandoned run
  // would then be unhandled and Jest would report it against whatever test runs next. This handler only marks that
  // branch as observed: the caller still gets `out` (and its rejection) whenever drive() returns it.
  out.catch(() => undefined)
  // Upper bound on fake time: a run that waits longer than this (a longer deadline, an extra backoff) fails here
  // instead of passing slowly. Empty fake-timer steps cost almost no real time, so the test timeout would not catch it.
  for (let step = 0; !done; step++) {
    owned()
    if (step >= DRIVE_MAX_STEPS) {
      throw new Error(`run did not finish within ${(DRIVE_MAX_STEPS * DRIVE_STEP_MS) / 1000} s of fake time`)
    }
    await jest.advanceTimersByTimeAsync(DRIVE_STEP_MS)
  }
  owned()
  return out
}

/** A provider that receives the batch but never answers: the deadline aborts it. */
const hangingFetcher = () =>
  jest.fn<ReturnType<Fetcher>, Parameters<Fetcher>>(
    (_url, init) =>
      new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })
  )

const answer = (body: Record<string, unknown>) => jest.fn<ReturnType<Fetcher>, Parameters<Fetcher>>(async () => ({ ok: true, status: 200, json: async () => body }))

describe("finding 4: budget is reserved before every network attempt, over a rolling 60 seconds", () => {
  it("with one lookup left, a batch that timed out at the provider is not sent a second time", async () => {
    await enqueueIpLookup(db, "8.8.8.8", new Date())
    const fetcher = hangingFetcher()
    const result = await drive(() => runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, limits: { perMinute: 1, perDay: 1 } }))
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(await charged()).toBe(1)
    expect(result).toMatchObject({ claimed: 1, saved: 0, failed: 1, failure: "timeout" })
    expect(await row("8.8.8.8")).toMatchObject({ status: "pending", attempts: 1 })
  })

  it("a retry the budget allows is charged too: every request sent is a lookup counted", async () => {
    await enqueueIpLookup(db, "8.8.8.8", new Date())
    const fetcher = hangingFetcher()
    await drive(() => runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, limits: { perMinute: 10, perDay: 10 } }))
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(await charged()).toBe(fetcher.mock.calls.length)
    expect(jest.now() - T0.getTime()).toBeGreaterThanOrEqual(2 * LOOKUP_DEADLINE_MS)
  })

  it("counts the preceding 60 seconds, not the calendar minute", async () => {
    await enqueueIpLookup(db, "8.8.8.8", new Date())
    await drive(() => runIpEnrichment(db, { token: TOKEN, fetcher: answer({ "8.8.8.8": { ip: "8.8.8.8", country: "US" } }) as unknown as Fetcher, limits: { perMinute: 1, perDay: 100 } }))
    expect(await charged()).toBe(1)
    // 20 seconds later the calendar minute has changed, but the lookup is still inside the last 60 seconds.
    jest.setSystemTime(new Date(T0.getTime() + 20_000))
    expect((await usage(db, new Date())).minute).toBe(1)
    await enqueueIpLookup(db, "1.1.1.1", new Date())
    const second = answer({ "1.1.1.1": { ip: "1.1.1.1", country: "AU" } })
    const blocked = await drive(() => runIpEnrichment(db, { token: TOKEN, fetcher: second as unknown as Fetcher, limits: { perMinute: 1, perDay: 100 } }))
    expect(blocked.skipped).toBe("budget")
    expect(second).not.toHaveBeenCalled()
    // Once 60 seconds have passed the window frees up.
    jest.setSystemTime(new Date(T0.getTime() + 61_000))
    expect((await usage(db, new Date())).minute).toBe(0)
    const later = await drive(() => runIpEnrichment(db, { token: TOKEN, fetcher: second as unknown as Fetcher, limits: { perMinute: 1, perDay: 100 } }))
    expect(later.saved).toBe(1)
    expect((await usage(db, new Date())).day).toBe(2)
  })
})

describe("finding 5: an address that keeps answering without a group the plan has is not asked forever", () => {
  it("asks once more after a cool-off, then keeps the answer until the normal 30-day refresh", async () => {
    // The plan has shown privacy before, so an answer without it is partial.
    await saveHealth(db, {
      plan: { fingerprint: tokenFingerprint(TOKEN), answers: 5, seen: { location: 5, asn: 5, company: 5, privacy: 5 }, refused: [] },
      last_success_at: null,
      last_failure_at: null,
      last_failure_kind: null,
    })
    await enqueueIpLookup(db, "8.8.8.8", new Date())
    const partial = answer({ "8.8.8.8": { ip: "8.8.8.8", country: "US", asn: { asn: "AS15169", name: "Example" }, company: { name: "Example", type: "hosting" } } })
    const run = () => drive(() => runIpEnrichment(db, { token: TOKEN, fetcher: partial as unknown as Fetcher, limits: { perMinute: 100, perDay: 1000 } }))

    await run()
    expect(await row("8.8.8.8")).toMatchObject({ status: "pending", partial: true, attempts: 1 })
    // Every two minutes for an hour (the job's schedule): only one more lookup.
    for (let minute = 2; minute <= 60; minute += 2) {
      jest.setSystemTime(new Date(T0.getTime() + minute * 60_000))
      await run()
    }
    expect(partial).toHaveBeenCalledTimes(2)
    const after = await row("8.8.8.8")
    expect(after).toMatchObject({ status: "done", partial: true, next_attempt_at: null })
    expect(after.country).toBe("US")
  })

  it("a complete answer after a partial one clears the partial state", async () => {
    await saveHealth(db, {
      plan: { fingerprint: tokenFingerprint(TOKEN), answers: 5, seen: { location: 5, asn: 5, company: 5, privacy: 5 }, refused: [] },
      last_success_at: null,
      last_failure_at: null,
      last_failure_kind: null,
    })
    await enqueueIpLookup(db, "8.8.8.8", new Date())
    const base = { ip: "8.8.8.8", country: "US", asn: { asn: "AS15169", name: "Example" }, company: { name: "Example", type: "hosting" } }
    await drive(() => runIpEnrichment(db, { token: TOKEN, fetcher: answer({ "8.8.8.8": base }) as unknown as Fetcher }))
    jest.setSystemTime(new Date(T0.getTime() + 10 * 60_000))
    await drive(() => runIpEnrichment(db, { token: TOKEN, fetcher: answer({ "8.8.8.8": { ...base, privacy: { vpn: false, proxy: false, tor: false, relay: false, hosting: true } } }) as unknown as Fetcher }))
    expect(await row("8.8.8.8")).toMatchObject({ status: "done", partial: false, attempts: 0, next_attempt_at: null })
  })
})

describe("drive() itself", () => {
  it("a run abandoned at the fake-time cap that rejects later leaves no unhandled rejection", async () => {
    const unhandled: unknown[] = []
    const listener = (reason: unknown) => unhandled.push(reason)
    process.on("unhandledRejection", listener)
    try {
      let fail: (error: Error) => void = () => undefined
      const stuck = new Promise<never>((_, reject) => (fail = reject))
      await expect(drive(() => stuck)).rejects.toThrow("did not finish")
      fail(new Error("stale run failed after its test gave up"))
      await stuck.catch(() => undefined)
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", listener)
    }
  })
  it("a failure of the current run still reaches its test", async () => {
    await expect(drive(() => Promise.reject(new Error("current run failed")))).rejects.toThrow("current run failed")
  })
})
