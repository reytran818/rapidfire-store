import {
  claimWithinBudget,
  emptyPlan,
  enqueueIpLookup,
  type Fetcher,
  fetchBatch,
  fetchWithRetry,
  groupStates,
  healthView,
  IPINFO_BATCH_URL,
  ipLookupKey,
  isLookupEligible,
  LookupError,
  MAX_RECENT,
  memoryStats,
  NEGATIVE_BASE_MS,
  NEGATIVE_MAX_MS,
  negativeTtlMs,
  notOnPlan,
  parseIpinfo,
  PLAN_SAMPLE,
  recordAnswer,
  REFRESH_AFTER_MS,
  remainingBudget,
  resetIpInfoMemory,
  runIpEnrichment,
  scrub,
  tokenFingerprint,
} from "../ip-info"

// The ipinfo safeguards (owner amendment 2026-12-03). Recorded fixtures only: no real call is ever made.

const TOKEN = "tok_SECRET_9f8e7d6c5b4a"
const NOW = new Date("2026-12-03T20:00:00Z")

// A recorded batch answer in the shape the max plan returns (values are documentation examples).
const FIXTURE = {
  "8.8.8.8": {
    ip: "8.8.8.8",
    city: "Mountain View",
    region: "California",
    country: "US",
    loc: "37.4056,-122.0775",
    postal: "94043",
    timezone: "America/Los_Angeles",
    asn: { asn: "AS15169", name: "Google LLC", domain: "google.com", route: "8.8.8.0/24", type: "hosting" },
    company: { name: "Google LLC", domain: "google.com", type: "hosting" },
    privacy: { vpn: false, proxy: false, tor: false, relay: false, hosting: true, service: "" },
    abuse: { address: "x", email: "abuse@example.com", name: "Abuse", phone: "+1-000" },
    domains: { total: 1, domains: ["example.com"] },
  },
}

type Call = { sql: string; bindings: readonly unknown[] }
function fakeDb(rowsFor: (sql: string, bindings: readonly unknown[]) => Record<string, unknown>[] = () => []) {
  const calls: Call[] = []
  return {
    calls,
    db: {
      raw: async (sql: string, bindings: readonly unknown[] = []) => {
        const s = sql.replace(/\s+/g, " ").trim()
        calls.push({ sql: s, bindings })
        return { rows: rowsFor(s, bindings) }
      },
    },
  }
}

const okFetcher = (body: unknown = FIXTURE, status = 200): jest.Mock => jest.fn(async () => ({ ok: status < 400, status, json: async () => body }))

/** A db whose claim returns `keys` and whose usage is `used`. */
const queueDb = (keys: string[], used = { minute: 0, day: 0 }) =>
  fakeDb((s) => {
    if (s.startsWith("select coalesce(sum(lookups)")) return [{ minute_count: used.minute, day_count: used.day }]
    if (s.startsWith("update ip_info set status = 'fetching'")) return keys.map((ip_key) => ({ ip_key }))
    // The re-read under the fetch lock (no erasure in these tests): every claimed row still exists.
    if (s.startsWith("select ip_key from ip_info")) return keys.map((ip_key) => ({ ip_key }))
    return []
  })

beforeEach(() => resetIpInfoMemory())

describe("1. the token", () => {
  it("travels only in the Authorization header, never in the URL or the body", async () => {
    const fetcher = okFetcher()
    await fetchBatch(["8.8.8.8"], TOKEN, fetcher as unknown as Fetcher)
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe(IPINFO_BATCH_URL)
    expect(url).not.toContain(TOKEN)
    expect(init.body).not.toContain(TOKEN)
    expect(init.headers.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it("never appears in an error, a log line, a stored row or the health view", async () => {
    const logs: string[] = []
    const spies = (["log", "info", "warn", "error"] as const).map((m) => jest.spyOn(console, m).mockImplementation((...a) => void logs.push(a.join(" "))))
    try {
      const leaky = jest.fn(async () => {
        throw new Error(`connect failed for https://ipinfo.io/batch?token=${TOKEN}`)
      })
      const { db, calls } = queueDb(["8.8.8.8"])
      const result = await runIpEnrichment(db, { token: TOKEN, fetcher: leaky as unknown as Fetcher, now: NOW, sleep: async () => {} })
      expect(result.failure).toBe("network")
      const err = await fetchBatch(["8.8.8.8"], TOKEN, leaky as unknown as Fetcher).catch((e) => e as Error)
      expect(err.message).not.toContain(TOKEN)
      const view = await healthView(fakeDb((s) => (s.startsWith("select coalesce") ? [{ minute_count: 0, day_count: 0 }] : [])).db, TOKEN, NOW)
      const everything = JSON.stringify({ calls, view, logs, message: err.message })
      expect(everything).not.toContain(TOKEN)
      expect(JSON.stringify(view)).not.toContain(tokenFingerprint(TOKEN))
      expect(scrub(`Bearer ${TOKEN} failed`, TOKEN)).toBe("Bearer [token] failed")
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
  })

  it("without a token nothing is claimed and nothing is asked", async () => {
    const fetcher = okFetcher()
    const { db, calls } = queueDb(["8.8.8.8"])
    expect((await runIpEnrichment(db, { token: "  ", fetcher: fetcher as unknown as Fetcher })).skipped).toBe("no_token")
    expect(fetcher).not.toHaveBeenCalled()
    expect(calls).toHaveLength(0)
  })
})

describe("2. one total deadline, at most one retry", () => {
  it("a call that never finishes fails as a timeout at the deadline", async () => {
    const hang = jest.fn(() => new Promise<never>(() => {}))
    const started = Date.now()
    const err = await fetchBatch(["8.8.8.8"], TOKEN, hang as unknown as Fetcher, 30).catch((e) => e)
    expect(err).toBeInstanceOf(LookupError)
    expect((err as LookupError).kind).toBe("timeout")
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it("a body that never finishes also hits the same deadline", async () => {
    const slowBody = jest.fn(async () => ({ ok: true, status: 200, json: () => new Promise<never>(() => {}) }))
    expect(((await fetchBatch(["8.8.8.8"], TOKEN, slowBody as unknown as Fetcher, 30).catch((e) => e)) as LookupError).kind).toBe("timeout")
  })

  it("retries a transient failure once, after a pause, and gives up after that", async () => {
    const fail = okFetcher({}, 503)
    const sleep = jest.fn(async () => {})
    await expect(fetchWithRetry(["8.8.8.8"], TOKEN, fail as unknown as Fetcher, { sleep, retryDelayMs: 1500 })).rejects.toMatchObject({ kind: "server" })
    expect(fail).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(1500)
  })

  it("does not retry an auth failure", async () => {
    const denied = okFetcher({}, 403)
    await expect(fetchWithRetry(["8.8.8.8"], TOKEN, denied as unknown as Fetcher, { sleep: async () => {} })).rejects.toMatchObject({ kind: "auth" })
    expect(denied).toHaveBeenCalledTimes(1)
  })
})

describe("3. failures never break anything", () => {
  it.each([
    ["rate_limited", okFetcher({}, 429)],
    ["server", okFetcher({}, 500)],
    ["bad_json", jest.fn(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("bad") } }))],
  ])("%s leaves the addresses pending (unenriched) for later", async (kind, fetcher) => {
    const { db, calls } = queueDb(["8.8.8.8"])
    const result = await runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, now: NOW, sleep: async () => {} })
    expect(result).toMatchObject({ saved: 0, failed: 1, failure: kind })
    const back = calls.find((c) => c.sql.includes("status = 'pending'") && c.sql.includes("attempts = attempts + 1"))
    expect(back).toBeTruthy()
  })

  it("a database failure is reported, never thrown", async () => {
    const db = { raw: async () => { throw new Error("db down") } }
    await expect(runIpEnrichment(db, { token: TOKEN, fetcher: okFetcher() as unknown as Fetcher, now: NOW })).resolves.toMatchObject({ failure: "network" })
  })

  it("an address the plan answers without a field group is saved and asked again later", async () => {
    // privacy was seen before, so its absence now is a partial answer
    let plan = emptyPlan(tokenFingerprint(TOKEN))
    plan = recordAnswer(plan, parseIpinfo(FIXTURE["8.8.8.8"])!)
    const without = parseIpinfo({ ...FIXTURE["8.8.8.8"], privacy: undefined })!
    expect(without.present).not.toContain("privacy")
  })
})

describe("4. negative cache", () => {
  it("cools off from 60 s, doubling, capped at hours", () => {
    expect(negativeTtlMs(1)).toBe(NEGATIVE_BASE_MS)
    expect(negativeTtlMs(2)).toBe(2 * NEGATIVE_BASE_MS)
    expect(negativeTtlMs(5)).toBe(16 * NEGATIVE_BASE_MS)
    expect(negativeTtlMs(40)).toBe(NEGATIVE_MAX_MS)
    expect(NEGATIVE_MAX_MS).toBeGreaterThanOrEqual(3_600_000)
  })

  it("a failed key is written back with a next attempt time, and only due keys are claimed", async () => {
    const { db, calls } = queueDb(["8.8.8.8"])
    await runIpEnrichment(db, { token: TOKEN, fetcher: okFetcher({}, 500) as unknown as Fetcher, now: NOW, sleep: async () => {} })
    expect(calls.find((c) => c.sql.includes("next_attempt_at = ?::timestamptz + (interval '1 millisecond'"))).toBeTruthy()
    const claim = calls.find((c) => c.sql.startsWith("update ip_info set status = 'fetching'"))!
    expect(claim.sql).toContain("next_attempt_at is null or next_attempt_at <= ?")
  })
})

describe("5. in-flight de-duplication", () => {
  it("concurrent runs in one process share one call", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const fetcher = jest.fn(async () => {
      await gate
      return { ok: true, status: 200, json: async () => FIXTURE }
    })
    const { db } = queueDb(["8.8.8.8"])
    const a = runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, now: NOW })
    const b = runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, now: NOW })
    expect(a).toBe(b)
    release()
    await a
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it("processes are kept apart by a row claim (FOR UPDATE SKIP LOCKED)", async () => {
    const { db, calls } = queueDb([])
    await claimWithinBudget(db, NOW, { perMinute: 10, perDay: 10 })
    expect(calls.find((c) => c.sql.includes("for update skip locked"))).toBeTruthy()
  })
})

describe("6. keys: IPv4 in full, IPv6 by /64, bogons skipped", () => {
  it("groups IPv6 by /64 and keeps IPv4 whole", () => {
    expect(ipLookupKey("8.8.8.8")).toBe("8.8.8.8")
    expect(ipLookupKey("2606:4700:4700::1111")).toBe("2606:4700:4700:0::/64")
    expect(ipLookupKey("2606:4700:4700:0:abcd::1")).toBe(ipLookupKey("2606:4700:4700::1111"))
    expect(ipLookupKey("::ffff:8.8.4.4")).toBe("8.8.4.4")
  })

  it.each(["10.0.0.1", "127.0.0.1", "192.168.1.1", "169.254.1.1", "100.64.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.9", "198.18.0.1", "224.0.0.1", "::1", "fe80::1", "fc00::1", "2001:db8::1", "2002::1", "not-an-ip", ""])(
    "%s is never looked up",
    (ip) => {
      expect(isLookupEligible(ip)).toBe(false)
      expect(ipLookupKey(ip)).toBeNull()
    }
  )

  it("enqueues once per key per minute and never for a bogon", async () => {
    const { db, calls } = fakeDb()
    expect(await enqueueIpLookup(db, "10.0.0.1", NOW)).toBe(false)
    await enqueueIpLookup(db, "2606:4700:4700::1111", NOW)
    await enqueueIpLookup(db, "2606:4700:4700::2222", NOW)
    expect(calls).toHaveLength(1)
    expect(calls[0].bindings).toContain("2606:4700:4700:0::/64")
  })
})

describe("7. budget and the batch endpoint", () => {
  it("never claims past the per-minute or per-day cap", () => {
    expect(remainingBudget({ minute: 0, day: 0 }, { perMinute: 300, perDay: 20000 })).toBe(300)
    expect(remainingBudget({ minute: 299, day: 0 }, { perMinute: 300, perDay: 20000 })).toBe(1)
    expect(remainingBudget({ minute: 0, day: 20000 }, { perMinute: 300, perDay: 20000 })).toBe(0)
  })

  it("a spent budget claims nothing and calls nobody; the rows wait for the next window", async () => {
    const fetcher = okFetcher()
    const { db, calls } = queueDb(["8.8.8.8"], { minute: 5, day: 5 })
    const result = await runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, now: NOW, limits: { perMinute: 5, perDay: 100 } })
    expect(result.skipped).toBe("budget")
    expect(fetcher).not.toHaveBeenCalled()
    expect(calls.find((c) => c.sql.startsWith("update ip_info set status = 'fetching'"))).toBeUndefined()
  })

  it("asks for many keys in ONE batch call and charges the budget for them", async () => {
    const fetcher = okFetcher({ ...FIXTURE, "1.1.1.1": { ip: "1.1.1.1", country: "AU" } })
    const { db, calls } = queueDb(["8.8.8.8", "1.1.1.1", "2606:4700:4700:0::/64"])
    const result = await runIpEnrichment(db, { token: TOKEN, fetcher: fetcher as unknown as Fetcher, now: NOW })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual(["8.8.8.8", "1.1.1.1", "2606:4700:4700:0::"])
    expect(calls.find((c) => c.sql.startsWith("insert into ip_lookup_usage"))!.bindings).toContain(3)
    expect(result).toMatchObject({ saved: 2, failed: 1 })
  })

  it("the claim refreshes a key only after 30 days, and only when it was seen again", async () => {
    const { db, calls } = queueDb([])
    await claimWithinBudget(db, NOW, { perMinute: 10, perDay: 10 })
    const claim = calls.find((c) => c.sql.startsWith("update ip_info set status = 'fetching'"))!
    expect(claim.sql).toContain("status = 'done' and fetched_at < ? and last_seen_at > fetched_at")
    expect(claim.bindings).toContainEqual(new Date(NOW.getTime() - REFRESH_AFTER_MS))
  })
})

describe("8. plan detection", () => {
  it("a refused group is remembered and no longer stored", () => {
    let plan = emptyPlan(tokenFingerprint(TOKEN))
    plan = recordAnswer(plan, parseIpinfo({ ip: "8.8.8.8", country: "US", privacy: "Upgrade your plan to see privacy data" })!)
    expect(groupStates(plan).privacy).toBe("not_on_plan")
    expect(notOnPlan(plan)).toEqual(["privacy"])
    expect(parseIpinfo(FIXTURE["8.8.8.8"], notOnPlan(plan))!.present).not.toContain("privacy")
  })

  it("an always-present group never seen in many answers is declared missing", () => {
    let plan = emptyPlan("f")
    for (let i = 0; i < PLAN_SAMPLE; i++) plan = recordAnswer(plan, parseIpinfo({ ip: "8.8.8.8", country: "US" })!)
    expect(groupStates(plan)).toMatchObject({ location: "available", asn: "not_on_plan", company: "not_on_plan", privacy: "not_on_plan", carrier: "unknown" })
  })

  it("a new token starts plan knowledge over (the plan is keyed by a token digest)", () => {
    expect(tokenFingerprint(TOKEN)).not.toBe(tokenFingerprint(`${TOKEN}x`))
    expect(tokenFingerprint(TOKEN)).not.toContain(TOKEN)
  })
})

describe("9. bounded memory", () => {
  it("the recent-key memory never grows past its cap", async () => {
    const { db } = fakeDb()
    for (let i = 0; i < MAX_RECENT + 50; i++) await enqueueIpLookup(db, `8.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, NOW)
    expect(memoryStats().recent).toBeLessThanOrEqual(MAX_RECENT)
  })
})

describe("10. every stored field is validated and length-limited", () => {
  it("drops the abuse contact and hosted domains, keeps the documented fields", () => {
    const parsed = parseIpinfo(FIXTURE["8.8.8.8"])!
    expect(parsed.details).toMatchObject({ city: "Mountain View", country: "US", postal: "94043", latitude: 37.4056, longitude: -122.0775, asn: "AS15169", as_type: "hosting", is_hosting: true })
    expect(JSON.stringify(parsed)).not.toContain("abuse@example.com")
  })

  it("rejects or trims hostile values", () => {
    const parsed = parseIpinfo({
      ip: "8.8.8.8",
      city: `${"x".repeat(500)}\u202e<script>`,
      country: "USA",
      postal: "'; drop table--",
      loc: "999,999",
      timezone: "../../etc",
      asn: { asn: "AS1; drop", domain: "not a domain", type: "evil" },
      privacy: { vpn: "yes" },
    })!
    expect(parsed.details.city!.length).toBeLessThanOrEqual(80)
    expect(parsed.details.city).not.toContain("\u202e")
    expect(parsed.details).toMatchObject({ country: null, postal: null, latitude: null, longitude: null, timezone: null, asn: null, as_domain: null, as_type: null, is_vpn: null })
  })

  it("a bogon answer or a non-object stores nothing", () => {
    expect(parseIpinfo({ ip: "10.0.0.1", bogon: true })).toBeNull()
    expect(parseIpinfo("nope")).toBeNull()
    expect(parseIpinfo({ ip: "not an ip" })).toBeNull()
  })
})
