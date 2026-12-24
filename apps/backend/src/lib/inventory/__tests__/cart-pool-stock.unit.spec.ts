import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { assertCartPoolStock, assertNoOversoldReservation } from "../cart-pool-stock"
import { PAID_CART_NOT_PLACED_KIND } from "../pool-stock-alert"
import type { PoolLine } from "../pool-stock-core"

// Invented data only.
const line = (id: string, itemId: string, required: number, quantity: number, over: Partial<PoolLine> = {}): PoolLine => ({
  id,
  quantity,
  product_title: "Blue Dream",
  variant: { manage_inventory: true, allow_backorder: false, inventory_items: [{ inventory_item_id: itemId, required_quantity: required }] },
  ...over,
})

type World = {
  items: PoolLine[]
  locations?: string[]
  levels: Array<{ inventory_item_id: string; location_id: string; stocked_quantity: number; reserved_quantity: number }>
  failRead?: boolean
  failLevels?: boolean
  completedAt?: Date | null
  sessions?: unknown[]
  reservations?: Array<{ id: string; line_item_id: string; inventory_item_id: string; location_id: string; quantity: number; created_at: string }>
  failReservations?: boolean
  notificationRows?: Array<{ resource_id: string; status: string }>
  cacheStore?: Map<string, unknown>
  backorderItems?: string[]
}

function fakeContainer(world: World) {
  const warnings: string[] = []
  const emitted: Array<{ name: string; data: Record<string, unknown> }> = []
  const reads: string[] = []
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: { warn: (m: string) => warnings.push(m), info: () => undefined, error: () => undefined },
    [Modules.EVENT_BUS]: { emit: async (e: { name: string; data: Record<string, unknown> }) => void emitted.push(e) },
    [Modules.CACHE]: {
      get: async (key: string) => world.cacheStore?.get(key),
      set: async (key: string, value: unknown) => void world.cacheStore?.set(key, value),
    },
    [Modules.NOTIFICATION]: {
      listNotifications: async (f: { resource_id: string; status?: string[] }) =>
        (world.notificationRows ?? []).filter((r) => r.resource_id === f.resource_id && (!f.status || f.status.includes(r.status))).map(() => ({ id: "notif_1" })),
    },
    [ContainerRegistrationKeys.QUERY]: {
      graph: async ({ entity, filters = {} }: { entity: string; filters?: Record<string, unknown> }) => {
        reads.push(entity)
        if (world.failRead) throw new Error("connection reset")
        if (world.failLevels && entity !== "cart") throw new Error("levels unavailable")
        if (entity === "inventory_item") {
          const ids = filters.id as string[]
          return { data: ids.map((id) => ({ id, variants: [{ allow_backorder: (world.backorderItems ?? []).includes(id) }] })) }
        }
        if (entity === "order_cart") return { data: [{ order_id: "order_1" }] }
        if (entity === "order") return { data: [{ id: "order_1", sales_channel_id: "sc_1", items: world.items }] }
        if (entity === "reservation_item") {
          if (world.failReservations) throw new Error("reservations unavailable")
          return { data: world.reservations ?? [] }
        }
        if (entity === "cart") {
          return {
            data: [
              {
                id: "cart_1",
                sales_channel_id: "sc_1",
                completed_at: world.completedAt ?? null,
                items: world.items,
                payment_collection: { payment_sessions: world.sessions ?? [] },
              },
            ],
          }
        }
        if (entity === "sales_channel") return { data: [{ id: "sc_1", stock_locations: (world.locations ?? ["loc_1"]).map((id) => ({ id })) }] }
        if (entity === "inventory_level") {
          const ids = filters.inventory_item_id as string[]
          const locs = filters.location_id as string[]
          return { data: world.levels.filter((l) => ids.includes(l.inventory_item_id) && locs.includes(l.location_id)) }
        }
        return { data: [] }
      },
    },
  }
  return { container: { resolve: (key: string) => services[key] } as never, warnings, emitted, reads }
}

const level = (inventory_item_id: string, stocked_quantity: number, reserved_quantity = 0, location_id = "loc_1") => ({
  inventory_item_id,
  location_id,
  stocked_quantity,
  reserved_quantity,
})
const noPayment = { id: "cart_1", payment_collection: { payment_sessions: [] } }
const captured = { id: "cart_1", payment_collection: { payment_sessions: [{ provider_id: "pp_cashapp_default", status: "authorized" }] } }
const submittedCrypto = {
  id: "cart_1",
  payment_collection: { payment_sessions: [{ provider_id: "pp_crypto_default", status: "pending", data: { tx: "0xabc" } }] },
}
const octoPending = { id: "cart_1", payment_collection: { payment_sessions: [{ provider_id: "pp_octopay_native", status: "pending" }] } }
const oversold = (): World => ({ items: [line("a", "pool", 1, 8), line("b", "pool", 1, 12)], levels: [level("pool", 12)] })
const singleOver = (): World => ({ items: [line("a", "pool", 1, 13)], levels: [level("pool", 12)] })

describe("assertCartPoolStock: nothing paid yet", () => {
  it("refuses 8 + 12 on a pool of 12 before a payment session exists and at completion, naming the product", async () => {
    for (const phase of ["before-payment", "completion"] as const) {
      const { container, emitted } = fakeContainer(oversold())
      await expect(assertCartPoolStock(container, noPayment, { phase })).rejects.toThrow(/Blue Dream.*lower a quantity or remove one/)
      expect(emitted).toEqual([])
    }
  })

  it("refuses a single line over what is in stock before payment and at completion", async () => {
    for (const phase of ["before-payment", "completion"] as const) {
      await expect(assertCartPoolStock(fakeContainer(singleOver()).container, noPayment, { phase })).rejects.toThrow(/Blue Dream.*more than we have/)
    }
  })

  it("lets a single line that fits through", async () => {
    const world: World = { items: [line("a", "pool", 1, 12)], levels: [level("pool", 12)] }
    await expect(assertCartPoolStock(fakeContainer(world).container, noPayment, { phase: "completion" })).resolves.toBeUndefined()
  })

  it("a pool where any variant allows backorder is not judged, whatever sizes are in this bag", async () => {
    await expect(assertCartPoolStock(fakeContainer({ ...oversold(), backorderItems: ["pool"] }).container, noPayment, { phase: "completion" })).resolves.toBeUndefined()
    await expect(assertCartPoolStock(fakeContainer({ ...oversold(), backorderItems: ["other"] }).container, noPayment, { phase: "completion" })).rejects.toThrow(/lower/)
  })

  it("uses stocked minus reserved: a pool of 30 with 18 reserved holds 12", async () => {
    await expect(assertCartPoolStock(fakeContainer({ ...oversold(), levels: [level("pool", 30, 18)] }).container, noPayment, { phase: "completion" })).rejects.toThrow(/lower/)
    await expect(assertCartPoolStock(fakeContainer({ ...oversold(), levels: [level("pool", 30, 10)] }).container, noPayment, { phase: "completion" })).resolves.toBeUndefined()
  })

  it("reads only the locations linked to the cart's sales channel", async () => {
    const world = { ...oversold(), levels: [level("pool", 12, 0, "loc_1"), level("pool", 500, 0, "loc_other")] }
    await expect(assertCartPoolStock(fakeContainer(world).container, noPayment, { phase: "completion" })).rejects.toThrow(/lower/)
  })

  it("agrees with reservation across two locations: both 8s go to the first location that fits each", async () => {
    const world: World = {
      items: [line("a", "pool", 1, 8), line("b", "pool", 1, 8)],
      locations: ["loc_1", "loc_2"],
      levels: [level("pool", 10, 0, "loc_1"), level("pool", 10, 0, "loc_2")],
    }
    await expect(assertCartPoolStock(fakeContainer(world).container, noPayment, { phase: "completion" })).rejects.toThrow(/lower/)
  })

  it("a failed availability read refuses with a retry message (it never silently passes)", async () => {
    for (const failure of [{ failRead: true }, { failLevels: true }]) {
      await expect(assertCartPoolStock(fakeContainer({ ...oversold(), ...failure }).container, noPayment, { phase: "completion" })).rejects.toThrow("We could not check stock for your cart just now. Please try again in a moment.")
    }
  })

  it("makes no stock read for a cart with no managed lines", async () => {
    const world: World = { items: [line("a", "x", 1, 2, { variant: { manage_inventory: false } })], levels: [], failLevels: true }
    await expect(assertCartPoolStock(fakeContainer(world).container, noPayment, { phase: "completion" })).resolves.toBeUndefined()
  })
})

describe("assertCartPoolStock: a cart that is already an order (replay)", () => {
  it("returns at once when the caller's cart carries completed_at, for a paid cart and for one with no payment session", async () => {
    for (const cart of [{ ...captured, completed_at: new Date() }, { ...noPayment, completed_at: new Date() }]) {
      const { container, reads, emitted } = fakeContainer(oversold())
      await expect(assertCartPoolStock(container, cart, { phase: "completion" })).resolves.toBeUndefined()
      expect(reads).toEqual([])
      expect(emitted).toEqual([])
    }
  })

  it("returns at once when only the stored cart says it is completed (the hook's cart has no completed_at), and never reads it as a shortfall", async () => {
    // The cart's own reservations already count against the level, so 8 + 12 against 12 left would look short.
    for (const sessions of [[], [{ provider_id: "pp_cashapp_default", status: "authorized" }]]) {
      const { container, emitted } = fakeContainer({ ...oversold(), completedAt: new Date(), sessions })
      await expect(assertCartPoolStock(container, { id: "cart_1", payment_collection: { payment_sessions: sessions as never } }, { phase: "completion" })).resolves.toBeUndefined()
      expect(emitted).toEqual([])
    }
  })
})

describe("assertCartPoolStock: money has moved", () => {
  it.each([
    ["an authorized or captured session", captured],
    ["a crypto session holding a submitted transaction", submittedCrypto],
    ["an OctoSwitch card session still pending at the hook", octoPending],
  ])("does not refuse %s when the sizes add up to too much, and sends no alert yet (the order gets one once placed)", async (_name, cart) => {
    const { container, emitted } = fakeContainer(oversold())
    await expect(assertCartPoolStock(container, cart, { phase: "completion" })).resolves.toBeUndefined()
    expect(emitted).toEqual([])
  })

  it("does not refuse and does not alert on the way to payment", async () => {
    const { container, emitted } = fakeContainer(oversold())
    await expect(assertCartPoolStock(container, captured, { phase: "before-payment" })).resolves.toBeUndefined()
    expect(emitted).toEqual([])
  })

  it("a pending OctoSwitch session before payment is NOT money held: the cart is still refused", async () => {
    await expect(assertCartPoolStock(fakeContainer(oversold()).container, octoPending, { phase: "before-payment" })).rejects.toThrow(/lower/)
  })

  it.each([
    ["an authorized session", captured],
    ["a pending OctoSwitch session", octoPending],
  ])("a line that alone exceeds the stock on %s: no refusal, and a distinct 'NOT placed, customer has paid' alert naming the cart", async (_name, cart) => {
    const { container, emitted, warnings } = fakeContainer(singleOver())
    await expect(assertCartPoolStock(container, cart, { phase: "completion" })).resolves.toBeUndefined()
    expect(emitted).toHaveLength(1)
    expect(emitted[0].name).toBe("crypto-payment.staff-action-required")
    expect(emitted[0].data).toEqual(expect.objectContaining({ kind: PAID_CART_NOT_PLACED_KIND, cart_id: "cart_1", order_id: null }))
    expect(String(emitted[0].data.reason)).toContain("Blue Dream")
    expect(warnings.join("\n")).toContain("PAID CART NOT PLACED, A LINE IS OVER STOCK NEEDS STAFF ACTION cart_1")
  })

  it("an item with no level at the channel while nothing is paid: refused before payment and at completion", async () => {
    for (const phase of ["before-payment", "completion"] as const) {
      const { container, emitted } = fakeContainer({ items: [line("a", "pool", 1, 1)], levels: [] })
      await expect(assertCartPoolStock(container, noPayment, { phase })).rejects.toThrow(/Blue Dream.*more than we have/)
      expect(emitted).toEqual([])
    }
  })

  it.each([
    ["an authorized session", captured],
    ["a pending OctoSwitch session", octoPending],
  ])("an item with no level at the channel on %s: no refusal, and the 'NOT placed, customer has paid' alert", async (_name, cart) => {
    const { container, emitted, warnings } = fakeContainer({ items: [line("a", "pool", 1, 1)], levels: [] })
    await expect(assertCartPoolStock(container, cart, { phase: "completion" })).resolves.toBeUndefined()
    expect(emitted).toHaveLength(1)
    expect(emitted[0].data).toEqual(expect.objectContaining({ kind: PAID_CART_NOT_PLACED_KIND, cart_id: "cart_1", order_id: null }))
    expect(warnings.join("\n")).toContain("PAID CART NOT PLACED, A LINE IS OVER STOCK NEEDS STAFF ACTION cart_1")
  })

  describe("the not-placed alert once per cart", () => {
    const saved = { ...process.env }
    afterEach(() => {
      process.env = { ...saved }
    })
    const emailOn = () => {
      process.env.STAFF_ALERT_EMAILS = "ops@example.test"
      process.env.EMAIL_PROVIDER = "local"
    }

    it("email on: a sent or pending alert email on record keeps a retried completion quiet", async () => {
      emailOn()
      const retry = fakeContainer({ ...singleOver(), notificationRows: [{ resource_id: "cart_1", status: "success" }] })
      await assertCartPoolStock(retry.container, captured, { phase: "completion" })
      expect(retry.emitted).toEqual([])
      expect(retry.warnings).toEqual([])
    })

    it("email on: the marker never stops an email. The hourly cap was hit or the send failed (no sent row), so a retry emits again and only the log line stays single", async () => {
      emailOn()
      const cacheStore = new Map<string, unknown>()
      const first = fakeContainer({ ...singleOver(), cacheStore, notificationRows: [{ resource_id: "cart_1", status: "failure" }] })
      await assertCartPoolStock(first.container, captured, { phase: "completion" })
      expect(first.emitted).toHaveLength(1)
      expect(first.warnings.filter((w) => w.includes("PAID CART NOT PLACED"))).toHaveLength(1)
      // The cap clears or the provider recovers: the retry emits again, with the marker set and the failed row not counting.
      const retry = fakeContainer({ ...singleOver(), cacheStore, notificationRows: [{ resource_id: "cart_1", status: "failure" }] })
      await assertCartPoolStock(retry.container, captured, { phase: "completion" })
      expect(retry.emitted).toHaveLength(1)
      expect(retry.warnings.filter((w) => w.includes("PAID CART NOT PLACED"))).toHaveLength(0)
      // Once an email is on record the next retry is quiet.
      const done = fakeContainer({ ...singleOver(), cacheStore, notificationRows: [{ resource_id: "cart_1", status: "pending" }] })
      await assertCartPoolStock(done.container, captured, { phase: "completion" })
      expect(done.emitted).toEqual([])
    })
  })

  it("with email off (no notification rows) the not-placed alert is still logged and emitted once per cart, from the shared cache marker", async () => {
    const savedRecipients = process.env.STAFF_ALERT_EMAILS
    delete process.env.STAFF_ALERT_EMAILS
    const cacheStore = new Map<string, unknown>()
    const first = fakeContainer({ ...singleOver(), cacheStore })
    await assertCartPoolStock(first.container, captured, { phase: "completion" })
    expect(first.emitted).toHaveLength(1)
    const retry = fakeContainer({ ...singleOver(), cacheStore })
    await assertCartPoolStock(retry.container, captured, { phase: "completion" })
    expect(retry.emitted).toEqual([])
    expect(retry.warnings).toEqual([])
    if (savedRecipients !== undefined) process.env.STAFF_ALERT_EMAILS = savedRecipients
  })

  it("sends no not-placed alert for a crypto cart: the crypto re-check job already flags it", async () => {
    const { container, emitted } = fakeContainer(singleOver())
    await expect(assertCartPoolStock(container, submittedCrypto, { phase: "completion" })).resolves.toBeUndefined()
    expect(emitted).toEqual([])
  })

  it("a leftover pending OctoSwitch session behind a Cash App one does not make an unpaid Cash App cart count as paid", async () => {
    const cashAppFirst = { id: "cart_1", payment_collection: { payment_sessions: [{ provider_id: "pp_cashapp_default", status: "pending" }, { provider_id: "pp_octopay_native", status: "pending" }] } }
    await expect(assertCartPoolStock(fakeContainer(oversold()).container, cashAppFirst, { phase: "completion" })).rejects.toThrow(/lower a quantity/)
  })

  it("an alert that cannot be emitted still never refuses the paid cart", async () => {
    const world = fakeContainer(singleOver())
    const broken = {
      resolve: (key: string) => (key === Modules.EVENT_BUS ? { emit: async () => Promise.reject(new Error("bus down")) } : (world.container as { resolve: (k: string) => unknown }).resolve(key)),
    } as never
    await expect(assertCartPoolStock(broken, captured, { phase: "completion" })).resolves.toBeUndefined()
    expect(world.warnings.join("\n")).toContain("could not be emitted")
  })

  it("a failed read never refuses a paid cart: it logs a line for staff", async () => {
    const { container, emitted, warnings } = fakeContainer({ ...oversold(), failRead: true })
    await expect(assertCartPoolStock(container, captured, { phase: "completion" })).resolves.toBeUndefined()
    expect(emitted).toEqual([])
    expect(warnings.join("\n")).toContain("could not read stock after money moved on cart cart_1")
  })
})

describe("assertNoOversoldReservation (the beforePaymentAuthorization hook)", () => {
  const rows = (...quantities: number[]) =>
    quantities.map((quantity, i) => ({ id: `res_${i}`, line_item_id: ["a", "b"][i], inventory_item_id: "pool", location_id: "loc_1", quantity, created_at: "2026-11-03T10:00:00Z" }))
  const afterReservation = (stocked: number, sessions: unknown[] = []): World => ({
    items: [line("a", "pool", 14, 1), line("b", "pool", 28, 1)],
    levels: [level("pool", stocked, 42)],
    reservations: rows(14, 28),
    sessions,
  })
  const paid = [{ provider_id: "pp_cashapp_default", status: "authorized" }]

  it("throws the shopper message when the order's own reservation took its location past the stock and nothing is paid", async () => {
    await expect(assertNoOversoldReservation(fakeContainer(afterReservation(40)).container, "cart_1")).rejects.toThrow(/Blue Dream.*lower a quantity or remove one/)
  })

  it("passes when the stock covers the reservation", async () => {
    await expect(assertNoOversoldReservation(fakeContainer(afterReservation(42)).container, "cart_1")).resolves.toBeUndefined()
  })

  it("does not blame the order for a later cart that overdrew the pool afterwards", async () => {
    const world = afterReservation(48)
    world.levels = [level("pool", 48, 72)]
    world.reservations = [...rows(14, 28), { id: "res_late", line_item_id: "zz", inventory_item_id: "pool", location_id: "loc_1", quantity: 30, created_at: "2026-11-03T10:00:09Z" }]
    await expect(assertNoOversoldReservation(fakeContainer(world).container, "cart_1")).resolves.toBeUndefined()
  })

  it("does not throw once money has moved (the order stays; staff are told by the order alert)", async () => {
    await expect(assertNoOversoldReservation(fakeContainer(afterReservation(40, paid)).container, "cart_1")).resolves.toBeUndefined()
    const octo = afterReservation(40, [{ provider_id: "pp_octopay_native", status: "pending" }])
    await expect(assertNoOversoldReservation(fakeContainer(octo).container, "cart_1")).resolves.toBeUndefined()
  })

  it("a failed read with nothing paid throws (an unchecked unpaid order is not kept); after money moved it does not", async () => {
    await expect(assertNoOversoldReservation(fakeContainer({ ...afterReservation(40), failReservations: true }).container, "cart_1")).rejects.toThrow("We could not check stock for your cart just now. Please try again in a moment.")
    await expect(assertNoOversoldReservation(fakeContainer({ ...afterReservation(40, paid), failReservations: true }).container, "cart_1")).resolves.toBeUndefined()
    await expect(assertNoOversoldReservation(fakeContainer({ ...afterReservation(40), failLevels: true }).container, "cart_1")).rejects.toThrow("We could not check stock for your cart just now. Please try again in a moment.")
  })

  it("when the cart itself cannot be read nobody knows if money moved: the order stands and a line is logged", async () => {
    const { container, warnings } = fakeContainer({ ...afterReservation(40), failRead: true })
    await expect(assertNoOversoldReservation(container, "cart_1")).resolves.toBeUndefined()
    expect(warnings.join("\n")).toContain("could not read the cart after reservation")
  })
})
