import { fakeContainer } from "../../../../lib/email/__tests__/fakes"
import { fakeLifecycleService } from "../../../../lib/email/__tests__/lifecycle-fakes"
import { ensurePreference } from "../../../../lib/email/preferences"
import { cartToken, confirmToken, unsubscribeToken } from "../../../../lib/email/tokens"
import { POST as restore } from "../../cart-recovery/restore/route"
import { GET as unsubscribeLookup, POST as unsubscribe } from "../unsubscribe/route"
import { POST as confirm } from "../confirm/route"

const SECRET = "unit-test-secret-0123456789"
beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = SECRET
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
})

function call(handler: (req: never, res: never) => Promise<void>, req: Record<string, unknown>) {
  const out: { status: number; json: any; headers: Record<string, string> } = { status: 200, json: undefined, headers: {} }
  const res = {
    setHeader: (k: string, v: string) => {
      out.headers[k] = v
    },
    status: (code: number) => {
      out.status = code
      return res
    },
    json: (body: unknown) => {
      out.json = body
    },
  }
  return handler(req as never, res as never).then(() => out)
}

function scope(carts: any[] = [], settings = {}, services: Record<string, unknown> = {}) {
  const lifecycle = fakeLifecycleService(settings)
  const query = {
    graph: async ({ entity, filters }: any) => ({ data: entity === "cart" ? carts.filter((c) => c.id === filters.id) : [] }),
  }
  const w = fakeContainer({}, undefined, { emailLifecycle: lifecycle.service, query, ...services })
  return { ...w, lifecycle, scope: w.container }
}

const cart = (over: Record<string, unknown> = {}) => ({ id: "cart_1", completed_at: null, items: [{ id: "i1", quantity: 1 }], ...over })

const mockRun = { create: jest.fn(), add: jest.fn() }
jest.mock("@medusajs/core-flows", () => ({
  createCartWorkflow: () => ({ run: (args: unknown) => mockRun.create(args) }),
  addToCartWorkflow: () => ({ run: (args: unknown) => mockRun.add(args) }),
}))

describe("POST /store/cart-recovery/restore", () => {
  beforeEach(() => {
    mockRun.create.mockReset().mockResolvedValue({ result: { id: "cart_new" } })
    mockRun.add.mockReset().mockResolvedValue({})
  })
  const full = (over: Record<string, unknown> = {}) =>
    cart({ items: [{ variant_id: "variant_1", quantity: 1 }], region_id: "reg_us", sales_channel_id: "sc_1", customer_id: "cus_g", customer: { has_account: false }, email: "victim@example.test", ...over })

  it("opens a NEW cart holding only the items, never the original cart", async () => {
    const w = scope([full()])
    const out = await call(restore, { body: { token: cartToken("cart_1", SECRET) }, scope: w.scope, auth_context: {} })
    expect(out.status).toBe(200)
    expect(out.json).toEqual({ ok: true, cart_id: "cart_new", item_count: 1 })
    expect(out.headers["Cache-Control"]).toBe("private, no-store")
    expect(JSON.stringify(out.json)).not.toContain("cart_1")
    expect(mockRun.create).toHaveBeenCalledWith({ input: { region_id: "reg_us", sales_channel_id: "sc_1" } })
    expect(JSON.stringify([mockRun.create.mock.calls, mockRun.add.mock.calls])).not.toContain("victim@example.test")
  })

  it("remembers the new cart on the reminder row so its completion counts as recovery", async () => {
    const w = scope([full()])
    await (w.lifecycle.service as any).createAbandonedCarts({ cart_id: "cart_1", email: "a@example.test", status: "active" })
    await call(restore, { body: { token: cartToken("cart_1", SECRET) }, scope: w.scope, auth_context: {} })
    expect([...w.lifecycle.carts.values()][0].restored_cart_id).toBe("cart_new")
  })

  it("an account's cart needs that account signed in: 403 anonymous, 200 for the owner, 403 for another customer", async () => {
    const w = scope([full({ customer_id: "cus_1", customer: { has_account: true } })])
    const body = { token: cartToken("cart_1", SECRET) }
    expect((await call(restore, { body, scope: w.scope, auth_context: {} })).status).toBe(403)
    expect((await call(restore, { body, scope: w.scope, auth_context: { actor_id: "cus_2" } })).status).toBe(403)
    expect((await call(restore, { body, scope: w.scope, auth_context: { actor_id: "cus_1" } })).status).toBe(200)
  })

  it("never returns another cart: a token for cart_2 does not open cart_1", async () => {
    const w = scope([full()])
    const out = await call(restore, { body: { token: cartToken("cart_2", SECRET) }, scope: w.scope, auth_context: {} })
    expect(out.status).toBe(400)
    expect(JSON.stringify(out.json)).not.toContain("cart_1")
    expect(mockRun.create).not.toHaveBeenCalled()
  })

  it("refuses tokens of another purpose, a different secret, an expired token and junk", async () => {
    const w = scope([full()])
    const wrongPurpose = await call(restore, { body: { token: unsubscribeToken("cart_1", SECRET) }, scope: w.scope, auth_context: {} })
    const wrongSecret = await call(restore, { body: { token: cartToken("cart_1", "another-secret-0123456789") }, scope: w.scope, auth_context: {} })
    const expired = await call(restore, { body: { token: cartToken("cart_1", SECRET, Date.now() - 8 * 24 * 3600 * 1000) }, scope: w.scope, auth_context: {} })
    for (const out of [wrongPurpose, wrongSecret, expired]) {
      expect(out.status).toBe(400)
      expect(out.json).toEqual({ ok: false, reason: "invalid" })
    }
    await expect(call(restore, { body: { token: "x", extra: 1 }, scope: w.scope, auth_context: {} })).rejects.toThrow()
    expect(mockRun.create).not.toHaveBeenCalled()
  })

  it("answers 410 for a cart that was ordered, one that is empty, and one already marked recovered", async () => {
    const done = scope([full({ completed_at: "2026-10-11T00:00:00Z" })])
    expect((await call(restore, { body: { token: cartToken("cart_1", SECRET) }, scope: done.scope, auth_context: {} })).status).toBe(410)
    const empty = scope([full({ items: [] })])
    expect((await call(restore, { body: { token: cartToken("cart_1", SECRET) }, scope: empty.scope, auth_context: {} })).json).toEqual({ ok: false, reason: "empty" })
    const recovered = scope([full()])
    await (recovered.lifecycle.service as any).createAbandonedCarts({ cart_id: "cart_1", email: "a@example.test", status: "recovered" })
    expect((await call(restore, { body: { token: cartToken("cart_1", SECRET) }, scope: recovered.scope, auth_context: {} })).status).toBe(410)
  })

  it("answers the same for a cart that was paid at the main store: it is an order there", async () => {
    let paid: unknown = { id: "paid" }
    const octocartBridge = { options: { role: "sub-brand" }, findRecord: async (_namespace: string, key: string) => key === "cart_1" && paid, records: async () => [] }
    const w = scope([full()], {}, { octocartBridge })
    const open = () => call(restore, { body: { token: cartToken("cart_1", SECRET) }, scope: w.scope, auth_context: {} })
    expect(await open()).toMatchObject({ status: 410, json: { ok: false, reason: "completed" } })
    expect(mockRun.create).not.toHaveBeenCalled()
    paid = null
    expect((await open()).status).toBe(200)
  })

  it("an unknown cart gives the same answer as a bad token", async () => {
    const w = scope([])
    const out = await call(restore, { body: { token: cartToken("cart_missing", SECRET) }, scope: w.scope, auth_context: {} })
    expect(out).toMatchObject({ status: 400, json: { ok: false, reason: "invalid" } })
  })
})

describe("unsubscribe and confirm routes", () => {
  it("GET shows a masked address and changes nothing; POST suppresses; both need a valid unsub token", async () => {
    const w = scope()
    const pref = await ensurePreference(w.lifecycle.service as never, "buyer@example.test")
    const token = unsubscribeToken(pref.id, SECRET)

    const look = await call(unsubscribeLookup, { query: { t: token }, scope: w.scope })
    expect(look.json).toEqual({ valid: true, email: "b***@e***.test", unsubscribed: false })
    expect(w.lifecycle.suppressions.size).toBe(0)

    const done = await call(unsubscribe, { body: { token }, scope: w.scope })
    expect(done.json).toEqual({ ok: true, email: "b***@e***.test" })
    expect(w.lifecycle.suppressions.size).toBe(1)
    expect((await call(unsubscribeLookup, { query: { t: token }, scope: w.scope })).json.unsubscribed).toBe(true)

    expect((await call(unsubscribe, { body: { token: cartToken(pref.id, SECRET) }, scope: w.scope })).status).toBe(400)
    expect((await call(unsubscribeLookup, { query: { t: "junk" }, scope: w.scope })).json).toEqual({ valid: false })
  })

  it("an unsubscribe token for a deleted preference row is a 404, not a crash", async () => {
    const w = scope()
    const out = await call(unsubscribe, { body: { token: unsubscribeToken("emlp_gone", SECRET) }, scope: w.scope })
    expect(out.status).toBe(404)
  })

  it("confirm: only the confirm token for the current request works, and an unsubscribe token does not", async () => {
    const w = scope()
    const pref = await ensurePreference(w.lifecycle.service as never, "buyer@example.test")
    const now = Date.now()
    await (w.lifecycle.service as any).updateEmailPreferences({ id: pref.id, marketing: "pending", marketing_requested_at: new Date(now) })
    expect((await call(confirm, { body: { token: unsubscribeToken(pref.id, SECRET) }, scope: w.scope })).status).toBe(400)
    // the message equals the reason: it is what the storefront's SDK client surfaces
    expect((await call(confirm, { body: { token: confirmToken(pref.id, now - 60_000, SECRET, now) }, scope: w.scope })).json).toEqual({ ok: false, reason: "superseded", message: "superseded" })
    const ok = await call(confirm, { body: { token: confirmToken(pref.id, now, SECRET, now) }, scope: w.scope })
    expect(ok.json).toEqual({ ok: true, email: "b***@e***.test" })
  })
})
