import { serialiseCustomerRequest } from "../../../../lib/data-requests/routes"
import { EventEmitter } from "node:events"

const ingestBatch = jest.fn(async () => ({ stored: 1 }))
jest.mock("../../../../lib/visitor-tracking/ingest", () => ({ ingestBatch: (...a: unknown[]) => (ingestBatch as any)(...a) }))
jest.mock("../../../../lib/visitor-tracking/config", () => ({ isTrackingEnabled: () => true, visitorHashSecret: () => "x".repeat(32) }))
jest.mock("../../../../lib/visitor-tracking/service-access", () => ({ dbOf: () => ({}), orderVerifier: () => async (id: string) => { (global as any).__log?.push(`verify:${id}`); return { value: 1, currency_code: "usd" } } }))

import { POST } from "../route"

const vid = "a".repeat(32)
const body = { v: 1, vid, events: [{ type: "page_view", path: "/us" }] }

function makeScope(erased: boolean, log: string[]) {
  const locking = { execute: async (key: unknown, job: () => Promise<unknown>) => { log.push(`lock:${String(key)}`); try { return await job() } finally { log.push("unlock") } } }
  return { resolve: (k: string) => k === "locking" ? locking : { listEmailSuppressions: async () => (erased ? [{ id: "supp" }] : []) } }
}
function res() {
  const r: any = { statusCode: 0, body: undefined, setHeader() {}, status(c: number) { r.statusCode = c; return r }, json(b: unknown) { r.body = b; return r }, end() { return r } }
  return r
}

describe("POST /store/visitor-events writer boundary", () => {
  beforeEach(() => ingestBatch.mockClear())
  it("takes the data-requests writer boundary for the write even with no cart or customer", async () => {
    const log: string[] = []
    const scope = makeScope(false, log)
    const req: any = { scope, body, headers: { "user-agent": "Mozilla/5.0 Chrome" }, method: "POST", originalUrl: "/store/visitor-events" }
    // The store middleware takes no lock for a subject-less request...
    await serialiseCustomerRequest(req, new EventEmitter() as never, (() => {}) as never)
    expect(log).toEqual([])
    // ...so the handler itself must hold the shared boundary around the SQL write.
    ingestBatch.mockImplementationOnce((async () => { log.push("ingest"); return { stored: 1 } }) as never)
    const out = res()
    await POST(req, out)
    expect(log).toEqual(["lock:data-requests", "ingest", "unlock"])
    expect(out.statusCode).toBe(202)
  })
  it("re-checks erasure inside the lock and writes nothing for an erased visitor", async () => {
    const log: string[] = []
    const req: any = { scope: makeScope(true, log), body, headers: { "user-agent": "Mozilla/5.0 Chrome" }, method: "POST" }
    const out = res()
    await POST(req, out)
    expect(ingestBatch).not.toHaveBeenCalled()
    expect(out.body).toEqual({ ok: false })
  })
  it("verifies orders before taking the lock and holds it only for the re-check and upsert", async () => {
    const log: string[] = []
    ;(global as any).__log = log
    const locking = { execute: async (key: unknown, job: () => Promise<unknown>) => { log.push("lock"); try { return await job() } finally { log.push("unlock") } } }
    const scope = { resolve: (k: string) => k === "locking" ? locking : { listEmailSuppressions: async () => { log.push("check"); return [] } } }
    const oid = "order_01ABCDEFGHJKMNPQRSTVWXYZ12"
    const b = { v: 1, vid, events: [{ type: "purchase", path: "/us/order/x", order_id: oid }] }
    ingestBatch.mockImplementationOnce((async (_d: unknown, _b: unknown, ctx: any) => { log.push("ingest"); await ctx.verifyOrder(oid); return { stored: 1 } }) as never)
    const out = res()
    await POST({ scope, body: b, headers: { "user-agent": "Mozilla/5.0 Chrome" }, method: "POST" } as any, out)
    delete (global as any).__log
    const inside = log.slice(log.indexOf("lock"), log.indexOf("unlock") + 1)
    expect(log.indexOf("verify:" + oid)).toBeGreaterThanOrEqual(0)
    expect(log.indexOf("verify:" + oid)).toBeLessThan(log.indexOf("lock"))
    expect(inside.some((x) => x.startsWith("verify"))).toBe(false)
    expect(inside).toContain("check")
    expect(inside).toContain("ingest")
    expect(log.slice(0, log.indexOf("lock")).includes("check")).toBe(true)
  })
})
