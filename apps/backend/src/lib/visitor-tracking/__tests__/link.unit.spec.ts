import { decideLinkKind, linkVisitorToCustomer, type LinkStore, SIGNUP_WINDOW_MS } from "../link"

const KEY = "c".repeat(32)
const VISITOR = `vis_${KEY}`
const NOW = new Date("2026-10-11T20:00:00Z")

function memoryStore(init: { visitors?: Record<string, string | null>; customers?: Record<string, Date> } = {}) {
  const visitors = new Map<string, string | null>(Object.entries(init.visitors ?? {}))
  const customers = new Map<string, Date>(Object.entries(init.customers ?? {}))
  const events: { visitor_id: string; type: string }[] = []
  const store: LinkStore = {
    async ensureVisitor(id) {
      if (!visitors.has(id)) visitors.set(id, null)
    },
    async customerOf(id) {
      return visitors.get(id) ?? null
    },
    async setCustomerIfUnset(id, customerId) {
      if (visitors.get(id)) return false
      visitors.set(id, customerId)
      return true
    },
    async customerHasVisitor(customerId) {
      return [...visitors.values()].includes(customerId)
    },
    async customerCreatedAt(id) {
      return customers.get(id) ?? null
    },
    async insertEvent(row) {
      events.push({ visitor_id: row.visitor_id, type: row.type })
    },
  }
  return { store, visitors, events }
}

const customerAuth = (id: string) => ({ actor_id: id, actor_type: "customer" })

describe("visitor tracking: linking a visitor to a customer", () => {
  it("links from the auth token and records a login", async () => {
    const m = memoryStore({ customers: { cus_1: new Date("2025-01-01") } })
    const r = await linkVisitorToCustomer(m.store, { auth: customerAuth("cus_1"), body: { visitor_id: KEY }, now: NOW })
    expect(r).toEqual({ status: "linked", kind: "login" })
    expect(m.visitors.get(VISITOR)).toBe("cus_1")
    expect(m.events).toEqual([{ visitor_id: VISITOR, type: "login" }])
  })

  it("cannot be forged: a customer_id in the body is ignored", async () => {
    const m = memoryStore({ customers: { cus_attacker: new Date("2025-01-01"), cus_victim: new Date("2025-01-01") } })
    const r = await linkVisitorToCustomer(m.store, {
      auth: customerAuth("cus_attacker"),
      body: { visitor_id: KEY, customer_id: "cus_victim", customerId: "cus_victim", actor_id: "cus_victim" },
      now: NOW,
    })
    expect(r.status).toBe("linked")
    expect(m.visitors.get(VISITOR)).toBe("cus_attacker")
  })

  it("refuses a request with no customer token, and a staff token", async () => {
    const m = memoryStore()
    for (const auth of [null, undefined, {}, { actor_id: "user_1", actor_type: "user" }, { actor_id: null, actor_type: "customer" }]) {
      const r = await linkVisitorToCustomer(m.store, { auth, body: { visitor_id: KEY, customer_id: "cus_1" }, now: NOW })
      expect(r.status).toBe("unauthenticated")
    }
    expect(m.visitors.size).toBe(0)
    expect(m.events).toHaveLength(0)
  })

  it("rejects an invalid visitor id", async () => {
    const m = memoryStore()
    for (const body of [{}, { visitor_id: "short" }, { visitor_id: 5 }, null, "x"]) {
      expect((await linkVisitorToCustomer(m.store, { auth: customerAuth("cus_1"), body, now: NOW })).status).toBe("invalid_visitor")
    }
  })

  it("never re-links a visitor that already belongs to another customer", async () => {
    const m = memoryStore({ visitors: { [VISITOR]: "cus_owner" } })
    const r = await linkVisitorToCustomer(m.store, { auth: customerAuth("cus_other"), body: { visitor_id: KEY }, now: NOW })
    expect(r.status).toBe("conflict")
    expect(m.visitors.get(VISITOR)).toBe("cus_owner")
    expect(m.events).toHaveLength(0)
  })

  it("is idempotent for the same customer (no second event)", async () => {
    const m = memoryStore({ customers: { cus_1: new Date("2025-01-01") } })
    await linkVisitorToCustomer(m.store, { auth: customerAuth("cus_1"), body: { visitor_id: KEY }, now: NOW })
    const again = await linkVisitorToCustomer(m.store, { auth: customerAuth("cus_1"), body: { visitor_id: `vis_${KEY}` }, now: NOW })
    expect(again.status).toBe("already_linked")
    expect(m.events).toHaveLength(1)
  })

  it("records a signup for a brand-new account, a login for an older one", async () => {
    expect(decideLinkKind({ customerCreatedAt: new Date(NOW.getTime() - 60_000), alreadyHasVisitor: false, now: NOW })).toBe("signup")
    expect(decideLinkKind({ customerCreatedAt: new Date(NOW.getTime() - SIGNUP_WINDOW_MS - 1), alreadyHasVisitor: false, now: NOW })).toBe("login")
    expect(decideLinkKind({ customerCreatedAt: new Date(NOW.getTime() - 60_000), alreadyHasVisitor: true, now: NOW })).toBe("login")
    expect(decideLinkKind({ customerCreatedAt: null, alreadyHasVisitor: false, now: NOW })).toBe("login")
    const m = memoryStore({ customers: { cus_new: new Date(NOW.getTime() - 30_000) } })
    const r = await linkVisitorToCustomer(m.store, { auth: customerAuth("cus_new"), body: { visitor_id: KEY }, now: NOW })
    expect(r).toEqual({ status: "linked", kind: "signup" })
  })

  it("a lost race ends in conflict, not a second owner", async () => {
    const m = memoryStore({ customers: { cus_1: new Date("2025-01-01") } })
    const racing: LinkStore = {
      ...m.store,
      async setCustomerIfUnset(id) {
        m.visitors.set(id, "cus_winner")
        return false
      },
    }
    const r = await linkVisitorToCustomer(racing, { auth: customerAuth("cus_1"), body: { visitor_id: KEY }, now: NOW })
    expect(r.status).toBe("conflict")
    expect(m.events).toHaveLength(0)
  })
})
