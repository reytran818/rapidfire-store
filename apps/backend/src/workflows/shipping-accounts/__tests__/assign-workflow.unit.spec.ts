import { ContainerRegistrationKeys, createMedusaContainer, MedusaError, Modules } from "@medusajs/framework/utils"
import { assignOrder, reassignPerson, repairShippingLinks, updateAccount } from "../../../lib/shipping-accounts/service"
import { SHIPPING_ACCOUNT_MODULE } from "../../../modules/shipping-account"

// Review findings 3 and 4, exercised through the real workflows with an in-memory module service that behaves like
// the real one where it matters: `withFeatureLock` runs one job at a time (the advisory lock) and rolls the job's writes
// back when it throws (the transaction). Writes made with any other context are recorded as "outside the transaction".

type Row = Record<string, any> & { id: string }
let seq = 0
const id = (p: string) => `${p}_${++seq}`

function fakeModule() {
  const db = { accounts: [] as Row[], assignments: [] as Row[], reassignments: [] as Row[] }
  let tail: Promise<unknown> = Promise.resolve()
  let tx: object | null = null
  const outside: string[] = []
  const fail: { createAssignment?: Error } = {}
  const note = (what: string, ctx: unknown) => {
    if (!tx || ctx !== tx) outside.push(what)
  }
  const match = (r: Row, f: Record<string, unknown>) => Object.entries(f).every(([k, v]) => (v === null ? r[k] == null : r[k] === v))
  const service = {
    db,
    outside,
    fail,
    async withFeatureLock<T>(job: (ctx: object) => Promise<T>): Promise<T> {
      const run = tail.then(async () => {
        const snapshot = JSON.parse(JSON.stringify(db))
        tx = {}
        try {
          return await job(tx)
        } catch (e) {
          Object.assign(db, snapshot)
          throw e
        } finally {
          tx = null
        }
      })
      tail = run.then(() => undefined, () => undefined)
      return run
    },
    async listShippingAccounts() {
      return db.accounts.map((a) => ({ ...a }))
    },
    async listShippingAssignments(f: Record<string, unknown> = {}) {
      return db.assignments.filter((r) => match(r, f)).map((r) => ({ ...r }))
    },
    async listShippingReassignments() {
      return db.reassignments.map((r) => ({ ...r }))
    },
    async createShippingAssignments(row: Row, ctx?: unknown) {
      note("createShippingAssignments", ctx)
      if (fail.createAssignment) throw fail.createAssignment
      const created = { ...row, id: id("shpasg"), created_at: new Date(Date.now() + seq).toISOString(), superseded_at: null, superseded_by: null }
      db.assignments.push(created)
      return { ...created }
    },
    async updateShippingAssignments(data: Row | Row[], ctx?: unknown) {
      note("updateShippingAssignments", ctx)
      for (const d of [data].flat()) Object.assign(db.assignments.find((r) => r.id === d.id)!, d)
    },
    async deleteShippingAssignments(rid: string, ctx?: unknown) {
      note("deleteShippingAssignments", ctx)
      db.assignments = db.assignments.filter((r) => r.id !== rid)
    },
    async createShippingReassignments(row: Row, ctx?: unknown) {
      note("createShippingReassignments", ctx)
      const created = { ...row, id: id("shprea"), created_at: new Date(Date.now() + seq).toISOString() }
      db.reassignments.push(created)
      return { ...created }
    },
    async updateShippingReassignments(data: Row | Row[], ctx?: unknown) {
      note("updateShippingReassignments", ctx)
      for (const d of [data].flat()) Object.assign(db.reassignments.find((r) => r.id === d.id)!, d)
    },
    async deleteShippingReassignments(rid: string, ctx?: unknown) {
      note("deleteShippingReassignments", ctx)
      db.reassignments = db.reassignments.filter((r) => r.id !== rid)
    },
    async updateShippingAccounts(data: Row, ctx?: unknown) {
      note("updateShippingAccounts", ctx)
      const a = db.accounts.find((x) => x.id === data.id)!
      Object.assign(a, data)
      return { ...a }
    },
  }
  return service
}

function setup() {
  const module = fakeModule()
  module.db.accounts.push({ id: "acc_a", title: "A", carrier: "UPS", status: "active" }, { id: "acc_b", title: "B", carrier: "UPS", status: "active" })
  const orders: Record<string, Row> = {}
  const links = { order: new Map<string, string>(), customer: new Set<string>() }
  const failLink: { order?: Error; customer?: Error; orderAlways?: Error; dismiss?: Error; stallCustomer?: Promise<never> } = {}
  const seen = { stalled: false }
  const delay = () => new Promise((r) => setTimeout(r, 5))
  const query = {
    async graph(input: { entity: string; filters: { id: string | string[] } }) {
      await delay()
      const ids = [input.filters.id].flat()
      if (input.entity === "order") return { data: ids.filter((i) => orders[i]).map((i) => ({ ...orders[i], shipping_account: links.order.has(i) ? { id: links.order.get(i) } : null })) }
      return { data: ids.map((i) => ({ id: i, shipping_accounts: [...links.customer].filter((k) => k.startsWith(`${i}|`)).map((k) => ({ id: k.split("|")[1] })) })) }
    },
  }
  const link = {
    async create(data: any) {
      for (const d of [data].flat()) {
        if (d[Modules.ORDER]) {
          if (failLink.order) {
            // One-shot: the create of the NEW link fails; putting the old one back works.
            const e = failLink.order
            delete failLink.order
            throw e
          }
          if (failLink.orderAlways) throw failLink.orderAlways
          links.order.set(d[Modules.ORDER].order_id, d[SHIPPING_ACCOUNT_MODULE].shipping_account_id)
        } else {
          if (failLink.stallCustomer) {
            // One-shot: this create waits until the test releases it, then fails.
            const stall = failLink.stallCustomer
            delete failLink.stallCustomer
            seen.stalled = true
            await stall
          }
          if (failLink.customer) throw failLink.customer
          links.customer.add(`${d[Modules.CUSTOMER].customer_id}|${d[SHIPPING_ACCOUNT_MODULE].shipping_account_id}`)
        }
      }
    },
    async dismiss(data: any) {
      if (failLink.dismiss) throw failLink.dismiss
      for (const d of [data].flat()) {
        if (d[Modules.ORDER]) {
          if (links.order.get(d[Modules.ORDER].order_id) === d[SHIPPING_ACCOUNT_MODULE].shipping_account_id) links.order.delete(d[Modules.ORDER].order_id)
        } else links.customer.delete(`${d[Modules.CUSTOMER].customer_id}|${d[SHIPPING_ACCOUNT_MODULE].shipping_account_id}`)
      }
    },
  }
  ;(link as any).list = async (filters: any) => {
    const out: Array<Record<string, string>> = []
    for (const f of [filters].flat()) {
      if (f[Modules.ORDER]) {
        const oid = f[Modules.ORDER].order_id
        if (links.order.get(oid) === f[SHIPPING_ACCOUNT_MODULE].shipping_account_id) out.push({ order_id: oid, shipping_account_id: links.order.get(oid)! })
      } else {
        const cid = f[Modules.CUSTOMER].customer_id
        const aid = f[SHIPPING_ACCOUNT_MODULE].shipping_account_id
        if (links.customer.has(`${cid}|${aid}`)) out.push({ customer_id: cid, shipping_account_id: aid })
      }
    }
    return out
  }
  const container = createMedusaContainer()
  container.register(SHIPPING_ACCOUNT_MODULE, { resolve: () => module } as never)
  container.register(ContainerRegistrationKeys.QUERY, { resolve: () => query } as never)
  container.register(ContainerRegistrationKeys.LINK, { resolve: () => link } as never)
  container.register(Modules.LOCKING, { resolve: () => ({ execute: (_k: unknown, job: () => Promise<unknown>) => job() }) } as never)
  const order = (oid: string, customer = "cus_1") => {
    orders[oid] = { id: oid, display_id: Number(oid.replace(/\D/g, "")) || null, email: `${customer}@example.com`, customer_id: customer, customer: { has_account: true, phone: null }, shipping_address: null }
  }
  const current = (oid: string) => module.db.assignments.filter((r) => r.order_id === oid && !r.superseded_at)
  return { module, container, order, links, failLink, current, seen }
}

beforeAll(() => {
  process.env.SHIPPING_ACCOUNTS_MATCH_KEY = "unit-test-matching-key-0123456789abcdef"
})
afterAll(() => {
  delete process.env.SHIPPING_ACCOUNTS_MATCH_KEY
})

describe("finding 4: assignments, moves and status changes are decided on the locked state", () => {
  it("two simultaneous first orders of one customer cannot go on two accounts without a reason", async () => {
    const t = setup()
    t.order("order_1")
    t.order("order_2")
    const results = await Promise.allSettled([
      assignOrder(t.container, { order_id: "order_1", account_id: "acc_a", actor: null }),
      assignOrder(t.container, { order_id: "order_2", account_id: "acc_b", actor: null }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult
    expect(refused.reason.message).toMatch(/Type a reason/)
    expect(refused.reason.type).toBe(MedusaError.Types.INVALID_DATA)
    const live = t.module.db.assignments.filter((r) => !r.superseded_at)
    expect(new Set(live.map((r) => r.account_id)).size).toBe(1)
    expect(t.module.outside).toEqual([])
  })

  it("an assignment queued behind a retirement sees the account as retired", async () => {
    const t = setup()
    t.order("order_1")
    const [assign, retire] = await Promise.allSettled([
      assignOrder(t.container, { order_id: "order_1", account_id: "acc_b", actor: null }),
      updateAccount(t.container, "acc_b", { status: "retired" }, null),
    ])
    expect(retire.status).toBe("fulfilled")
    expect(assign.status).toBe("rejected")
    expect((assign as PromiseRejectedResult).reason.message).toMatch(/retired/)
    expect(t.module.db.assignments).toEqual([])
  })

  it("a move to another account and a new order of that customer are serialised", async () => {
    const t = setup()
    t.order("order_1")
    await assignOrder(t.container, { order_id: "order_1", account_id: "acc_a", actor: null })
    t.order("order_2")
    const [moved, second] = await Promise.allSettled([
      reassignPerson(t.container, { person_id: "order_1", to_account_id: "acc_b", reason: "Account A is closing", actor: null }),
      assignOrder(t.container, { order_id: "order_2", account_id: "acc_a", actor: null }),
    ])
    expect(moved.status).toBe("fulfilled")
    // The move is decided first, so order 2 on the old account A is now an override without a reason.
    expect(second.status).toBe("rejected")
    expect(t.module.outside).toEqual([])
  })
})

describe("finding 3: failures never leave a partial write behind", () => {
  async function onA() {
    const t = setup()
    t.order("order_1")
    await assignOrder(t.container, { order_id: "order_1", account_id: "acc_a", actor: null })
    const before = JSON.parse(JSON.stringify(t.module.db.assignments))
    expect(t.links.order.get("order_1")).toBe("acc_a")
    return { t, before }
  }

  it("a failure creating the replacement row rolls back the supersede (one transaction)", async () => {
    const { t, before } = await onA()
    t.module.fail.createAssignment = new Error("insert failed")
    await expect(assignOrder(t.container, { order_id: "order_1", account_id: "acc_b", reason: "Customer asked for B", actor: null })).rejects.toMatchObject({ message: expect.stringMatching(/insert failed/) })
    expect(t.module.db.assignments).toEqual(before)
    expect(t.current("order_1").map((r) => r.account_id)).toEqual(["acc_a"])
    expect(t.links.order.get("order_1")).toBe("acc_a")
  })

  // Since review shipping-accounts-4: rows are the source of truth. A link failure no longer undoes the saved row
  // (that undo raced newer writes); it leaves the row's "links pending" marker and reports needs_repair.
  it("a failure creating the customer link keeps the new assignment, reports needs_repair and leaves the marker", async () => {
    const { t } = await onA()
    t.failLink.customer = new Error("customer link failed")
    const out = await assignOrder(t.container, { order_id: "order_1", account_id: "acc_b", reason: "Customer asked for B", actor: null })
    expect(out.links).toBe("needs_repair")
    expect(t.current("order_1").map((r) => r.account_id)).toEqual(["acc_b"])
    expect(t.current("order_1")[0].links_pending_at).toBeTruthy()
  })

  it("a failure creating the order link leaves the marker (the old link goes first: one link per order)", async () => {
    const { t } = await onA()
    t.failLink.order = new Error("order link failed")
    const out = await assignOrder(t.container, { order_id: "order_1", account_id: "acc_b", reason: "Customer asked for B", actor: null })
    expect(out.links).toBe("needs_repair")
    expect(t.current("order_1").map((r) => r.account_id)).toEqual(["acc_b"])
    expect(t.links.order.has("order_1")).toBe(false)
    expect(t.current("order_1")[0].links_pending_at).toBeTruthy()
  })

  it("a failure linking customers after a move keeps the move and leaves its marker", async () => {
    const { t } = await onA()
    t.failLink.customer = new Error("customer link failed")
    const out = await reassignPerson(t.container, { person_id: "order_1", to_account_id: "acc_b", reason: "Account A is closing", actor: null })
    expect(out.links).toBe("needs_repair")
    expect(t.module.db.reassignments).toHaveLength(1)
    expect(t.module.db.reassignments[0].links_pending_at).toBeTruthy()
  })

  it("every row write of a successful change happens inside the locked transaction", async () => {
    const { t } = await onA()
    await assignOrder(t.container, { order_id: "order_1", account_id: "acc_b", reason: "Customer asked for B", actor: null })
    expect(t.current("order_1").map((r) => r.account_id)).toEqual(["acc_b"])
    expect(t.links.order.get("order_1")).toBe("acc_b")
    expect(t.current("order_1")[0].links_pending_at).toBeNull()
    expect(t.module.outside).toEqual([])
  })
})

// Review shipping-accounts-4 findings 1 and 2. Links are derived from the assignment rows (the source of truth). After
// any outcome, every order's link and every customer's links either match the rows, or a durable "links pending" marker
// is left on a row so staff see it and the repair step can re-derive them.
describe("links always follow the assignment rows", () => {
  const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
  async function until(cond: () => boolean) {
    for (let i = 0; i < 400 && !cond(); i++) await tick(5)
    expect(cond()).toBe(true)
  }
  async function onA() {
    const t = setup()
    t.module.db.accounts.push({ id: "acc_c", title: "C", carrier: "UPS", status: "active" })
    t.order("order_1")
    await assignOrder(t.container, { order_id: "order_1", account_id: "acc_a", actor: null })
    return t
  }
  type T = Awaited<ReturnType<typeof onA>>
  const wantCustomerLinks = (t: T) => {
    const want = new Set<string>()
    for (const r of t.module.db.assignments) if (r.customer_id) want.add(`${r.customer_id}|${r.account_id}`)
    for (const r of t.module.db.reassignments) for (const c of r.customer_ids ?? []) want.add(`${c}|${r.to_account_id}`)
    return [...want].sort()
  }
  const consistent = (t: T, oid: string) => (t.links.order.get(oid) ?? null) === (t.current(oid)[0]?.account_id ?? null) && JSON.stringify([...t.links.customer].sort()) === JSON.stringify(wantCustomerLinks(t))
  const pending = (t: T) => [...t.module.db.assignments, ...t.module.db.reassignments].filter((r) => r.links_pending_at)
  const consistentOrMarked = (t: T, oid: string) => consistent(t, oid) || pending(t).length > 0

  it("a stalled failing request cannot point the order link away from a newer successful assignment", async () => {
    const t = await onA()
    let release!: (e: Error) => void
    t.failLink.stallCustomer = new Promise<never>((_, reject) => (release = reject))
    const first = assignOrder(t.container, { order_id: "order_1", account_id: "acc_b", reason: "Customer asked for B", actor: null })
    await until(() => t.seen.stalled)
    const second = assignOrder(t.container, { order_id: "order_1", account_id: "acc_c", reason: "Customer asked for C", actor: null })
    await tick(30)
    release(new Error("customer link failed"))
    const [, s2] = await Promise.allSettled([first, second])
    expect(s2.status).toBe("fulfilled")
    expect(t.current("order_1").map((r) => r.account_id)).toEqual(["acc_c"])
    expect(t.links.order.get("order_1")).toBe("acc_c")
    expect(consistent(t, "order_1")).toBe(true)
    expect(pending(t)).toEqual([])
  })

  it("a persistent order link failure (create and its cleanup) leaves a marker, and repair re-derives the links", async () => {
    const t = await onA()
    t.failLink.orderAlways = new Error("order link failed")
    await assignOrder(t.container, { order_id: "order_1", account_id: "acc_b", reason: "Customer asked for B", actor: null }).catch(() => undefined)
    expect(consistentOrMarked(t, "order_1")).toBe(true)
    if (!consistent(t, "order_1")) expect(pending(t).map((r) => r.order_id)).toContain("order_1")
    delete t.failLink.orderAlways
    await repairShippingLinks(t.container)
    expect(consistent(t, "order_1")).toBe(true)
    expect(pending(t)).toEqual([])
  })

  it("a customer link failure whose cleanup also fails leaves a marker, and repair re-derives the links", async () => {
    const t = await onA()
    t.failLink.customer = new Error("customer link failed")
    t.failLink.dismiss = new Error("dismiss failed")
    await assignOrder(t.container, { order_id: "order_1", account_id: "acc_b", reason: "Customer asked for B", actor: null }).catch(() => undefined)
    expect(consistentOrMarked(t, "order_1")).toBe(true)
    delete t.failLink.customer
    delete t.failLink.dismiss
    await repairShippingLinks(t.container)
    expect(consistent(t, "order_1")).toBe(true)
    expect(pending(t)).toEqual([])
  })

  it("a failed repair keeps the marker (never cleared on a failure) and reports the failure", async () => {
    const t = await onA()
    t.failLink.customer = new Error("customer link failed")
    await reassignPerson(t.container, { person_id: "order_1", to_account_id: "acc_b", reason: "Account A is closing", actor: null }).catch(() => undefined)
    expect(consistentOrMarked(t, "order_1")).toBe(true)
    await expect(repairShippingLinks(t.container)).rejects.toBeTruthy()
    expect(pending(t).length).toBeGreaterThan(0)
    delete t.failLink.customer
    await repairShippingLinks(t.container)
    expect(consistent(t, "order_1")).toBe(true)
    expect(pending(t)).toEqual([])
  })
})
