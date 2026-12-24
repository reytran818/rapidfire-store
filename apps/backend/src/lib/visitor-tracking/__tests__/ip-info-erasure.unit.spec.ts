import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { performDeletion } from "../../data-requests/engine"
import { DATA_INVENTORY } from "../../data-requests/table-inventory"
import type { Db } from "../../search/db"
import { Migration20261203120000 } from "../../../modules/visitor-tracking/migrations/Migration20261203120000"
import { claimWithinBudget, enqueueIpLookup, type Fetcher, purgeErasedIpInfo, resetIpInfoMemory, runIpEnrichment } from "../ip-info"
import { runRetention } from "../retention"

// Review events-pipeline-3, finding 2: the ipinfo cache holds raw IPv4 addresses (and /64 prefixes) and the
// network location joined to visitors by ip_key. Erasure must remove the cache rows of the subject's addresses that
// nothing else still carries, and no lookup may start for an erased address. Synthetic data only.

const TOKEN = "tok_TEST_0123456789"
const NOW = new Date("2026-12-03T20:00:00Z")
const UNIQUE_IP = "8.8.4.4"
const SHARED_IP = "1.1.1.1"

let pg: PGlite
let db: Db
let statements: string[] = []

// Only the boot gets the PGlite limit; the setup after it keeps its own.
beforeAll(async () => {
  pg = await newPGlite()
  await pg.waitReady
}, PGLITE_TIMEOUT_MS)
beforeAll(async () => {
  await pg.exec(`create table visitor_event (id text primary key, visitor_id text, ip text, ip_key text, occurred_at timestamptz, deleted_at timestamptz);
    create table visitor (id text primary key, customer_id text, ip text, ip_key text, last_seen_at timestamptz, deleted_at timestamptz);
    create table visitor_daily_stat (id text);`)
  const migration = new Migration20261203120000({} as never, {} as never)
  await migration.up()
  for (const sql of migration.getQueries()) if (/ip_info|ip_lookup/.test(String(sql))) await pg.exec(String(sql))
  const raw: Db["raw"] = async (sql, bindings = []) => {
    statements.push(`${sql.replace(/\s+/g, " ").trim()} ${JSON.stringify(bindings)}`)
    let n = 0
    return pg.query(sql.replace(/\?/g, () => `$${++n}`), [...bindings])
  }
  db = { raw, transaction: async (work) => work(db) }
}, 180_000)
afterAll(async () => {
  await pg?.close()
}, 60_000)

beforeEach(async () => {
  resetIpInfoMemory()
  statements = []
  await pg.exec(`delete from ip_info; delete from ip_lookup_usage; delete from ip_lookup_health; delete from visitor_event; delete from visitor;`)
  // The subject: one visitor with a unique address and an address another visitor shares.
  await pg.exec(`insert into visitor (id, customer_id, ip, ip_key, last_seen_at) values
      ('vis_subject', 'cus_subject', '${UNIQUE_IP}', '${UNIQUE_IP}', now()),
      ('vis_other', null, '${SHARED_IP}', '${SHARED_IP}', now());
    insert into visitor_event (id, visitor_id, ip, ip_key, occurred_at) values
      ('ev_subject_1', 'vis_subject', '${UNIQUE_IP}', '${UNIQUE_IP}', now()),
      ('ev_subject_2', 'vis_subject', '${SHARED_IP}', '${SHARED_IP}', now()),
      ('ev_other', 'vis_other', '${SHARED_IP}', '${SHARED_IP}', now());`)
  await enqueueIpLookup(db, UNIQUE_IP, NOW)
  await enqueueIpLookup(db, SHARED_IP, NOW)
})

const keys = async () => (await pg.query<{ ip_key: string }>(`select ip_key from ip_info order by ip_key`)).rows.map((r) => r.ip_key)

/** A data-request scope whose visitor module deletes from the in-process database. */
function scope() {
  return {
    resolve: (key: string) => {
      if (key === "__pg_connection__") return db
      if (key === "visitorTracking") {
        return {
          deleteVisitorEvents: async (ids: string[]) => pg.query(`delete from visitor_event where id = any($1)`, [ids]),
          deleteVisitors: async (ids: string[]) => pg.query(`delete from visitor where id = any($1)`, [ids]),
        }
      }
      return new Proxy({}, { get: (_, method: string) => async (...args: unknown[]) => (method.startsWith("listAndCount") ? [[], 0] : { id: "x", args }) })
    },
  }
}

const subjectSnapshot = async () => ({
  customer: [{ id: "cus_subject", email: "subject@example.com" }],
  visitors: (await pg.query(`select * from visitor where customer_id = 'cus_subject'`)).rows as Record<string, unknown>[],
  visitor_events: (await pg.query(`select * from visitor_event where visitor_id = 'vis_subject'`)).rows as Record<string, unknown>[],
})

describe("finding 2: erasure reaches the ipinfo cache", () => {
  it("removes the subject's unshared address from the cache and keeps an address another visitor still carries", async () => {
    expect(await keys()).toEqual([SHARED_IP, UNIQUE_IP])
    await performDeletion(scope(), await subjectSnapshot(), "anon_example")
    expect((await pg.query(`select id from visitor_event`)).rows).toEqual([{ id: "ev_other" }])
    expect(await keys()).toEqual([SHARED_IP])
  })

  it("an erased address is never sent to ipinfo afterwards", async () => {
    await performDeletion(scope(), await subjectSnapshot(), "anon_example")
    const fetcher = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    await runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, now: NOW })
    const sent = (fetcher.mock.calls as unknown as [string, { body: string }][]).flatMap((c) => JSON.parse(c[1].body))
    expect(sent).not.toContain(UNIQUE_IP)
  })

  it("an address claimed before the erasure is re-checked under the fetch lock and not sent", async () => {
    const fetcher = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    let erased = false
    const racing: Db = {
      raw: async (sql, bindings) => {
        const result = await db.raw(sql, bindings)
        // The erasure commits right after this worker claimed the rows, before it calls ipinfo.
        if (!erased && sql.includes("set status = 'fetching'")) {
          erased = true
          await pg.query(`delete from visitor_event where visitor_id = 'vis_subject'; `)
          await pg.query(`delete from visitor where id = 'vis_subject'`)
          await purgeErasedIpInfo(db, [UNIQUE_IP, SHARED_IP])
        }
        return result
      },
    }
    racing.transaction = async (work) => work(racing)
    await runIpEnrichment(racing, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, now: NOW })
    const sent = (fetcher.mock.calls as unknown as [string, { body: string }][]).flatMap((c) => JSON.parse(c[1].body))
    expect(sent).toEqual([SHARED_IP])
  })

  it("the erasure and the worker share one lock: the worker checks rows after taking it, the erasure deletes after taking it", async () => {
    await claimWithinBudget(db, NOW, { perMinute: 10, perDay: 10 })
    statements = []
    await runIpEnrichment(db, { token: TOKEN, fetcher: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })) as unknown as Fetcher, now: new Date(NOW.getTime() + 11 * 60_000) })
    const lock = statements.findIndex((s) => s.includes("rf-ipinfo-fetch"))
    const recheck = statements.findIndex((s) => s.startsWith("select ip_key from ip_info"))
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(recheck).toBeGreaterThan(lock)
    statements = []
    await purgeErasedIpInfo(db, [UNIQUE_IP])
    expect(statements.findIndex((s) => s.includes("rf-ipinfo-fetch"))).toBeLessThan(statements.findIndex((s) => s.startsWith("delete from ip_info")))
  })

  it("retention removes a cache row nothing refers to after a day, not after the whole retention period", async () => {
    // No events left, so nothing is aggregated; the other visitor still carries the shared address.
    await pg.exec(`delete from visitor_event; delete from visitor where id = 'vis_subject';`)
    await pg.exec(`update ip_info set last_seen_at = now() - interval '2 days'`)
    // The daily archive is not under test here: its reads and writes answer nothing; the deletes run for real.
    const deletesOnly: Db = { raw: async (sql, bindings) => (/^\s*(select distinct|delete)/.test(sql) ? db.raw(sql, bindings) : { rows: [] }) }
    await runRetention(deletesOnly, { now: new Date(), retentionDays: 395 })
    expect(await keys()).toEqual([SHARED_IP])
  })

  it("the data-request inventory describes the cache as address data reached by erasure, not catalogue data", () => {
    const row = DATA_INVENTORY["custom.ip_info"]
    expect(row.find).toContain("ip_key")
    expect(row.find).not.toMatch(/Catalogue\/settings/)
    expect(row.erase).toMatch(/Delete/)
    for (const counter of ["custom.ip_lookup_usage", "custom.ip_lookup_health"]) expect(DATA_INVENTORY[counter].find).not.toMatch(/Catalogue\/settings/)
  })
})

// Review events-pipeline-4, finding 1: the cache keys were known only in memory and the purge ran after the subject's
// visitors and events were deleted. A failure in between left a retry (whose fresh snapshot is built from the rows that
// survived) with no way to find the cache row. The purge now runs before those rows are deleted, so any retry still
// sees them. Each case interrupts the erasure, rebuilds the snapshot, retries and checks nothing is kept or sent.
describe("review events-pipeline-4 finding 1: an interrupted erasure still purges the cache on retry", () => {
  const sentAfter = async () => {
    const fetcher = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    await runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, now: new Date(NOW.getTime() + 60 * 60_000) })
    return (fetcher.mock.calls as unknown as [string, { body: string }][]).flatMap((c) => JSON.parse(c[1].body))
  }

  /** The scope above, with one step that fails exactly once. */
  function failingOnce(step: "purge" | "customer") {
    let failed = false
    const base = scope()
    const failingDb: Db = {
      raw: async (sql, bindings) => {
        if (step === "purge" && !failed && /^\s*delete from ip_info/.test(sql)) {
          failed = true
          throw new Error("simulated purge failure")
        }
        return db.raw(sql, bindings)
      },
    }
    failingDb.transaction = async (work) => work(failingDb)
    return {
      resolve: (key: string) => {
        if (key === "__pg_connection__") return failingDb
        if (key === "customer" && step === "customer") {
          return {
            updateCustomers: async () => {
              if (!failed) {
                failed = true
                throw new Error("simulated failure after the visitors were deleted")
              }
              return { id: "cus_subject" }
            },
          }
        }
        return base.resolve(key)
      },
    }
  }

  for (const step of ["purge", "customer"] as const) {
    it(`a failure at the ${step} step is followed by a retry from a fresh snapshot that removes the unshared cache row`, async () => {
      const s = failingOnce(step)
      await expect(performDeletion(s, await subjectSnapshot(), "anon_example")).rejects.toThrow(/simulated/)
      // The prescribed recovery: a fresh preview, built only from the rows that survived the failed attempt.
      await performDeletion(s, await subjectSnapshot(), "anon_example")
      expect((await pg.query(`select id from visitor`)).rows).toEqual([{ id: "vis_other" }])
      expect(await keys()).toEqual([SHARED_IP])
      expect(await sentAfter()).not.toContain(UNIQUE_IP)
    })
  }

  it("the subject's own visitors and events never make its address look shared", async () => {
    await purgeErasedIpInfo(db, [UNIQUE_IP, SHARED_IP], { visitorIds: ["vis_subject"], eventIds: ["ev_subject_1", "ev_subject_2"] })
    expect(await keys()).toEqual([SHARED_IP])
  })
})
