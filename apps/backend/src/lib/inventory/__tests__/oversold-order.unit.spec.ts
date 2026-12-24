import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { reportOversoldOrder, scanRecentOrders } from "../oversold-order"
import { ORDER_POOL_OVERSOLD_KIND } from "../pool-stock-alert"
import type { PoolLine } from "../pool-stock-core"

// Invented data only.
const line = (id: string, itemId: string, required: number, quantity: number): PoolLine => ({
  id,
  quantity,
  product_title: "Blue Dream",
  variant: { manage_inventory: true, allow_backorder: false, inventory_items: [{ inventory_item_id: itemId, required_quantity: required }] },
})

type Order = { id: string; created_at?: string; metadata?: Record<string, unknown>; custom_display_id?: unknown; items: PoolLine[] }
type Reservation = { id: string; line_item_id: string; inventory_item_id: string; location_id: string; quantity: number; created_at: string }

type Options = { failNoteWrite?: boolean; failEmit?: boolean; notes?: Array<Record<string, any>>; stocked?: number; reservations?: Reservation[] }

// Reservations default to what an order of 3 eighths (7) and 1 half (28) holds: 49 units at one location.
const heldBy = (orderId: string, at = "2026-11-03T10:00:00Z"): Reservation[] => [
  { id: `${orderId}_a`, line_item_id: `${orderId}_a`, inventory_item_id: "pool", location_id: "loc_1", quantity: 21, created_at: at },
  { id: `${orderId}_b`, line_item_id: `${orderId}_b`, inventory_item_id: "pool", location_id: "loc_1", quantity: 28, created_at: at },
]
const order = (id = "order_1", over: Partial<Order> = {}): Order => ({ id, created_at: "2026-11-03T11:30:00Z", items: [line(`${id}_a`, "pool", 7, 3), line(`${id}_b`, "pool", 28, 1)], ...over })

function world(orders: Order[], options: Options = {}) {
  const warnings: string[] = []
  const emitted: Array<{ name: string; data: Record<string, unknown> }> = []
  const notes: Array<Record<string, any>> = options.notes ?? []
  const reservations = options.reservations ?? orders.flatMap((o) => heldBy(o.id))
  const tails = new Map<string, Promise<unknown>>()
  const asArray = (v: unknown) => (Array.isArray(v) ? v : [v])
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: { warn: (m: string) => warnings.push(m), info: () => undefined, error: () => undefined },
    [Modules.EVENT_BUS]: {
      emit: async (e: { name: string; data: Record<string, unknown> }) => {
        if (options.failEmit) throw new Error("bus down")
        emitted.push(e)
      },
    },
    [Modules.NOTIFICATION]: { listNotifications: async () => [] },
    // A real mutex per key, like the locking module: two callers on one key run one after the other.
    [Modules.LOCKING]: {
      execute: async (key: string, job: () => Promise<unknown>) => {
        const run = (tails.get(key) ?? Promise.resolve()).then(job)
        tails.set(key, run.catch(() => undefined))
        return run
      },
    },
    staff: {
      listStaffNotes: async (filters: { target_id: string | string[]; kind?: string | string[] }, config: { take?: number; skip?: number } = {}) => {
        const rows = notes.filter((n) => asArray(filters.target_id).includes(n.target_id) && (!filters.kind || asArray(filters.kind).includes(n.kind)))
        return rows.slice(config.skip ?? 0, (config.skip ?? 0) + (config.take ?? rows.length))
      },
      createStaffNotes: async (row: Record<string, any>) => {
        await Promise.resolve()
        if (options.failNoteWrite) throw new Error("db down")
        notes.push(row)
        return row
      },
    },
    [ContainerRegistrationKeys.QUERY]: {
      graph: async ({ entity, filters = {}, pagination }: { entity: string; filters?: Record<string, any>; pagination?: { skip?: number; take?: number } }) => {
        if (entity === "order") {
          const range = filters.created_at as { $gte?: string; $lt?: string } | undefined
          const inRange = (o: Order) =>
            !range || ((!range.$gte || Date.parse(o.created_at ?? "") >= Date.parse(range.$gte)) && (!range.$lt || Date.parse(o.created_at ?? "") < Date.parse(range.$lt)))
          const wanted = filters.id ? orders.filter((o) => o.id === filters.id) : orders.filter(inRange)
          const skip = pagination?.skip ?? 0
          const page = filters.id ? wanted : wanted.slice(skip, skip + (pagination?.take ?? wanted.length))
          return { data: page.map((o) => ({ ...o, sales_channel_id: "sc_1" })) }
        }
        if (entity === "sales_channel") return { data: [{ id: "sc_1", stock_locations: [{ id: "loc_1" }] }] }
        if (entity === "reservation_item") return { data: reservations.slice(pagination?.skip ?? 0, (pagination?.skip ?? 0) + (pagination?.take ?? reservations.length)) }
        return { data: [{ inventory_item_id: "pool", location_id: "loc_1", stocked_quantity: options.stocked ?? 48, reserved_quantity: 49 }] }
      },
    },
  }
  return { container: { resolve: (key: string) => services[key] } as never, warnings, emitted, notes }
}

describe("reportOversoldOrder (the placed order, judged by its own reservation)", () => {
  it("alerts once with the order id, records a staff note, and words it as a pool below zero", async () => {
    const w = world([order()])
    await expect(reportOversoldOrder(w.container, "order_1", { cartId: "cart_1" })).resolves.toBe("reported")
    expect(w.emitted).toHaveLength(1)
    expect(w.emitted[0].data).toEqual(expect.objectContaining({ kind: ORDER_POOL_OVERSOLD_KIND, order_id: "order_1", cart_id: "cart_1", payment_session_id: null }))
    expect(String(w.emitted[0].data.reason)).toContain("A stock pool this order draws on is below zero")
    expect(String(w.emitted[0].data.reason)).toContain("Blue Dream")
    expect(w.warnings.join("\n")).toContain("ORDER STOCK POOL BELOW ZERO NEEDS STAFF ACTION order_1")
    expect(w.notes).toEqual([expect.objectContaining({ target_type: "order", target_id: "order_1", kind: "system", author_id: null })])
    expect(String(w.notes[0].body)).toMatch(/^Stock check: a stock pool this order draws on is below zero/)
  })

  it("records a hidden clean marker when the order's own reservation fits, so the order is never judged again", async () => {
    const w = world([order()], { stocked: 49 })
    await expect(reportOversoldOrder(w.container, "order_1")).resolves.toBe("clean")
    expect(w.emitted).toEqual([])
    expect(w.notes).toEqual([expect.objectContaining({ kind: "stock_ok", target_id: "order_1" })])
    await expect(reportOversoldOrder(w.container, "order_1")).resolves.toBe("already")
    expect(w.notes).toHaveLength(1)
  })

  it("does not blame an honest order for a later cart that drove the pool below zero", async () => {
    const later: Reservation = { id: "late", line_item_id: "other_cart_line", inventory_item_id: "pool", location_id: "loc_1", quantity: 30, created_at: "2026-11-03T10:00:09Z" }
    const w = world([order()], { stocked: 48, reservations: [...heldBy("order_1").map((r) => ({ ...r, quantity: r.quantity === 28 ? 20 : r.quantity })), later] })
    await expect(reportOversoldOrder(w.container, "order_1")).resolves.toBe("clean")
    expect(w.emitted).toEqual([])
  })

  it("alerts once per order: a second run, a replay or the job finds the record and does nothing", async () => {
    const w = world([order()])
    await reportOversoldOrder(w.container, "order_1")
    await expect(reportOversoldOrder(w.container, "order_1")).resolves.toBe("already")
    expect(w.emitted).toHaveLength(1)
    expect(w.notes).toHaveLength(1)
  })

  it("the hook and the job running at the same moment write one record and one alert (a lock per order)", async () => {
    const w = world([order()])
    const results = await Promise.all([reportOversoldOrder(w.container, "order_1"), reportOversoldOrder(w.container, "order_1", { requireReservations: true })])
    expect(results.sort()).toEqual(["already", "reported"])
    expect(w.notes).toHaveLength(1)
    expect(w.emitted).toHaveLength(1)
  })

  it("never touches an imported order", async () => {
    const imported = order("order_old", { custom_display_id: 1001, metadata: { legacy_order_number: "1001", legacy_order_id: "k57abc" } })
    const w = world([imported])
    await expect(reportOversoldOrder(w.container, "order_old")).resolves.toBe("skipped")
    expect(w.emitted).toEqual([])
    expect(w.notes).toEqual([])
  })

  it("a failed note write is thrown and the next run alerts again (the email is idempotent) and records it", async () => {
    const w = world([order()], { failNoteWrite: true })
    await expect(reportOversoldOrder(w.container, "order_1")).rejects.toThrow("db down")
    expect(w.notes).toEqual([])
    await expect(reportOversoldOrder(world([order()]).container, "order_1")).resolves.toBe("reported")
  })

  it("writes no record when the alert could not be emitted, so the job tries again", async () => {
    const w = world([order()], { failEmit: true })
    await expect(reportOversoldOrder(w.container, "order_1")).resolves.toBe("retry")
    expect(w.notes).toEqual([])
  })

  it("at placement the wording is about this order's pool; the repair check says only 'check the pool' and never implies this order oversold", async () => {
    const placement = world([order()])
    await reportOversoldOrder(placement.container, "order_1")
    expect(String(placement.emitted[0].data.reason)).not.toContain("check the pool")
    const repair = world([order()])
    await reportOversoldOrder(repair.container, "order_1", { source: "repair" })
    for (const text of [String(repair.emitted[0].data.reason), String(repair.notes[0].body)]) {
      expect(text).toContain("check the pool")
      expect(text).toContain("later recount")
      expect(text).not.toMatch(/oversold|placed over/i)
    }
  })

  it("for the job, an order with no reservation left (fulfilled) is left alone and unrecorded", async () => {
    const w = world([order()], { reservations: [] })
    await expect(reportOversoldOrder(w.container, "order_1", { requireReservations: true })).resolves.toBe("skipped")
    expect(w.notes).toEqual([])
  })
})

describe.each([0, 86_400_000])("scanRecentOrders (the repair job, clock offset %i ms)", (clockOffset) => {
  const now = Date.parse("2026-11-03T12:00:00Z") + clockOffset
  // Every scan fixture follows the clock passed to the job, never the machine's current date.
  const recentOrder = (id: string, minutesAgo = 30) => order(id, { created_at: new Date(now - minutesAgo * 60_000).toISOString() })
  const manyOrders = (count: number) => Array.from({ length: count }, (_, i) => recentOrder(`order_${i}`))

  it("only looks at orders with no record yet and records each once", async () => {
    const w = world([recentOrder("order_1"), recentOrder("order_2")], { notes: [{ target_id: "order_2", kind: "stock_ok", body: "Stock check: ..." }] })
    const first = await scanRecentOrders(w.container, { now })
    expect(first).toEqual(expect.objectContaining({ scanned: 2, unrecorded: 1, reported: 1 }))
    const again = await scanRecentOrders(w.container, { now: now + 15 * 60_000 })
    expect(again).toEqual(expect.objectContaining({ scanned: 2, unrecorded: 0, reported: 0 }))
  })

  it("pages through every order and every record instead of capping at a page", async () => {
    const orders = manyOrders(450)
    const notes = orders.slice(0, 430).map((o) => ({ target_id: o.id, kind: "stock_ok", body: "Stock check: ok" }))
    const w = world(orders, { notes })
    const result = await scanRecentOrders(w.container, { now })
    expect(result.scanned).toBe(450)
    expect(result.unrecorded).toBe(20)
    expect(result.reported).toBe(20)
  })

  it("names an order that just left the window with no record in one clear staff line, and stays quiet for one that has a record", async () => {
    const aged = recentOrder("order_aged", 130)
    const recorded = recentOrder("order_done", 125)
    const tooOld = recentOrder("order_old", 300)
    const neverHeld = recentOrder("order_nores", 128) // e.g. a draft-order conversion: no reservation
    const w = world([aged, recorded, tooOld, neverHeld], {
      notes: [{ target_id: "order_done", kind: "stock_ok", body: "Stock check: ok" }],
      reservations: [...heldBy("order_aged"), ...heldBy("order_done"), ...heldBy("order_old")],
    })
    const result = await scanRecentOrders(w.container, { now })
    expect(result.agedOut).toBe(1)
    const lines = w.warnings.filter((m) => m.includes("ORDER STOCK CHECK NOT RECORDED"))
    expect(lines).toEqual([expect.stringContaining("order_aged")])
  })

  it("includes the two-hour boundary and leaves older orders to the age-out check", async () => {
    const w = world([recentOrder("order_boundary", 120), recentOrder("order_outside", 121)])
    const result = await scanRecentOrders(w.container, { now })
    expect(result).toEqual(expect.objectContaining({ scanned: 1, unrecorded: 1, reported: 1, agedOut: 1 }))
    expect(w.notes.map((note) => note.target_id)).toEqual(["order_boundary"])
    expect(w.warnings.filter((message) => message.includes("ORDER STOCK CHECK NOT RECORDED"))).toEqual([expect.stringContaining("order_outside")])
  })

  it("one failing order does not stop the others", async () => {
    const w = world([recentOrder("order_1"), recentOrder("order_2")], { failNoteWrite: true })
    const result = await scanRecentOrders(w.container, { now })
    expect(result.failed).toBe(2)
  })
})
