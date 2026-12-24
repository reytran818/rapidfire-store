import {
  holdsMoneyAtCompletion,
  ownEffectProblems,
  poolProblems,
  poolShortMessage,
  type LocationLevel,
  type PoolLine,
  type ReservationRow,
} from "../pool-stock-core"

// Invented data only. A pool is one inventory item shared by several sizes: each size draws required_quantity units.
const line = (id: string, itemId: string, required: number, quantity: number, over: Partial<PoolLine> = {}): PoolLine => ({
  id,
  quantity,
  product_title: "Blue Dream",
  variant: { manage_inventory: true, allow_backorder: false, inventory_items: [{ inventory_item_id: itemId, required_quantity: required }] },
  ...over,
})
const at = (...available: number[]): LocationLevel[] => available.map((a, i) => ({ location_id: `loc_${i + 1}`, available: a, stocked: a }))
const levels = (entries: Record<string, number[]>) => new Map(Object.entries(entries).map(([k, v]) => [k, at(...v)]))

describe("poolProblems (the rule, pure)", () => {
  it("refuses 8 + 12 units on one pool of 12, which Medusa accepts line by line", () => {
    const found = poolProblems([line("a", "pool", 1, 8), line("b", "pool", 1, 12)], levels({ pool: [12] }))
    expect(found).toEqual([expect.objectContaining({ kind: "sum", inventory_item_id: "pool", demand: 20, available: 12 })])
  })

  it("accepts the same two lines when the pool holds the total", () => {
    expect(poolProblems([line("a", "pool", 1, 8), line("b", "pool", 1, 12)], levels({ pool: [20] }))).toEqual([])
  })

  it("judges a single line too: 13 on 12 is over, 12 on 12 fits", () => {
    expect(poolProblems([line("a", "pool", 1, 13)], levels({ pool: [12] }))).toEqual([
      expect.objectContaining({ kind: "alone", demand: 13, available: 12 }),
    ])
    expect(poolProblems([line("a", "pool", 1, 12)], levels({ pool: [12] }))).toEqual([])
  })

  it("does not mix separately stocked sizes: each size has its own item", () => {
    expect(poolProblems([line("a", "eighth", 1, 8), line("b", "quarter", 1, 12)], levels({ eighth: [8], quarter: [12] }))).toEqual([])
  })

  it("counts half-gram pool units: eighth = 7, half = 28, 3 eighths + 1 half = 49 on 48", () => {
    const lines = [line("a", "pool", 7, 3), line("b", "pool", 28, 1)]
    expect(poolProblems(lines, levels({ pool: [48] }))).toEqual([expect.objectContaining({ kind: "sum", demand: 49, available: 48 })])
    expect(poolProblems(lines, levels({ pool: [49] }))).toEqual([])
  })

  it("counts a bundle line together with a loose line of the same pool", () => {
    const bundle = line("a", "pool", 2, 4, { metadata: { bundle: { id: "b1" } } })
    const loose = line("b", "pool", 7, 1)
    expect(poolProblems([bundle, loose], levels({ pool: [14] }))).toEqual([expect.objectContaining({ demand: 15 })])
    expect(poolProblems([bundle, loose], levels({ pool: [15] }))).toEqual([])
  })

  it("ignores variants Medusa does not track and leaves backorder variants out", () => {
    const untracked = line("b", "pool", 1, 50, { variant: { manage_inventory: false, inventory_items: [{ inventory_item_id: "pool", required_quantity: 1 }] } })
    const backorder = line("c", "pool", 1, 50, { variant: { manage_inventory: true, allow_backorder: true, inventory_items: [{ inventory_item_id: "pool", required_quantity: 1 }] } })
    expect(poolProblems([line("a", "pool", 1, 5), untracked, backorder], levels({ pool: [5] }))).toEqual([])
  })

  it("reports an item with no stock level at the channel as no_level (Medusa cannot reserve it)", () => {
    const found = poolProblems([line("a", "pool", 1, 8), line("b", "pool", 1, 12)], new Map())
    expect(found).toEqual([expect.objectContaining({ kind: "no_level", inventory_item_id: "pool", demand: 20, available: 0 })])
    expect(poolShortMessage(found)).toMatch(/Blue Dream.*more than we have/)
  })

  it("does not report no_level for a pool that a backorder variant is linked to, or for an untracked variant", () => {
    expect(poolProblems([line("a", "pool", 1, 8)], new Map(), new Set(["pool"]))).toEqual([])
    const untracked = line("b", "pool", 1, 5, { variant: { manage_inventory: false, inventory_items: [{ inventory_item_id: "pool", required_quantity: 1 }] } })
    expect(poolProblems([untracked], new Map())).toEqual([])
  })

  it("follows Medusa's location choice: each line goes to the first location that fits it alone", () => {
    // Two locations of 10. Medusa puts both 8s at the first one (each fits alone there), so it holds 16 against 10.
    const lines = [line("a", "pool", 1, 8), line("b", "pool", 1, 8)]
    expect(poolProblems(lines, levels({ pool: [10, 10] }))).toEqual([expect.objectContaining({ kind: "sum", demand: 16, available: 10 })])
    // A line that only fits the second location goes there.
    expect(poolProblems([line("a", "pool", 1, 8), line("b", "pool", 1, 12)], levels({ pool: [10, 20] }))).toEqual([])
    // A line larger than every location is over alone, however much the locations hold together.
    expect(poolProblems([line("a", "pool", 1, 15)], levels({ pool: [10, 10] }))).toEqual([expect.objectContaining({ kind: "alone", demand: 15 })])
  })
})

describe("poolShortMessage", () => {
  it("names the product, offers lower or remove, and has no numbers or scarcity wording", () => {
    const sum = poolProblems([line("a", "pool", 1, 8), line("b", "pool", 1, 12)], levels({ pool: [12] }))
    const alone = poolProblems([line("a", "pool", 1, 13)], levels({ pool: [12] }))
    for (const message of [poolShortMessage(sum), poolShortMessage(alone)]) {
      expect(message).toContain("Blue Dream")
      expect(message).toContain("in your cart")
      expect(message).not.toMatch(/\bbag\b/i)
      expect(message).toMatch(/lower .*or remove/)
      expect(message).not.toMatch(/\d|only|left|hurry|almost|selling fast/i)
    }
    expect(poolShortMessage(sum)).toContain("add up to more than we have")
  })

  it("names every product when several pools are short", () => {
    const lines = [line("a", "p1", 1, 8), line("b", "p1", 1, 12), line("c", "p2", 1, 3, { product_title: "Gelato" }), line("d", "p2", 1, 3, { product_title: "Gelato" })]
    const message = poolShortMessage(poolProblems(lines, levels({ p1: [12], p2: [5] })))
    expect(message).toContain("Blue Dream")
    expect(message).toContain("Gelato")
  })
})

describe("pools with a backorder-allowed size (decided per pool, not per cart)", () => {
  const backorderPool = new Set(["pool"])

  it("a cart of only ordinary sizes is not judged when ANY variant of that pool allows backorder", () => {
    // The shopper put no backorder size in the bag, yet the pool is one where going below zero is allowed.
    expect(poolProblems([line("a", "pool", 1, 8), line("c", "pool", 1, 8)], levels({ pool: [10] }), backorderPool)).toEqual([])
    expect(poolProblems([line("a", "pool", 1, 8), line("c", "pool", 1, 8)], levels({ pool: [10] }))).toHaveLength(1)
  })

  it("adding a backorder size to the bag is what used to switch the check off; now the pool decides, so other pools stay judged", () => {
    const backorderLine = line("b", "other", 1, 2, { variant: { manage_inventory: true, allow_backorder: true, inventory_items: [{ inventory_item_id: "other", required_quantity: 1 }] } })
    // "pool" has no backorder variant linked: still judged, whatever else is in the bag.
    expect(poolProblems([line("a", "pool", 1, 8), line("c", "pool", 1, 8), backorderLine], levels({ pool: [10], other: [0] }), new Set(["other"]))).toHaveLength(1)
  })

  it("an honest order is not blamed through earlier reservations of a backorder order on the same pool", () => {
    const rows: ReservationRow[] = [res("early", "bo_line", "pool", 20, "2026-11-03T09:00:00Z"), res("h", "a", "pool", 9, "2026-11-03T10:00:00Z")]
    const stocked = new Map([["pool", [{ location_id: "loc_1", available: -17, stocked: 12 }]]])
    expect(ownEffectProblems([line("a", "pool", 1, 9)], rows, stocked)).toHaveLength(1)
    expect(ownEffectProblems([line("a", "pool", 1, 9)], rows, stocked, backorderPool)).toEqual([])
  })
})

const res = (id: string, line_item_id: string, inventory_item_id: string, quantity: number, created_at: string, location_id = "loc_1"): ReservationRow => ({
  id,
  line_item_id,
  inventory_item_id,
  location_id,
  quantity,
  created_at,
})
const stockedAt = (stocked: number, location_id = "loc_1"): Map<string, LocationLevel[]> => new Map([["pool", [{ location_id, available: 0, stocked }]]])

describe("ownEffectProblems (judged by the order's own reservation, not by today's level)", () => {
  it("flags an order whose own lines took its location past the stock: 21 + 28 = 49 reserved on a stocked 48", () => {
    const lines = [line("a", "pool", 7, 3), line("b", "pool", 28, 1)]
    const rows = [res("r1", "a", "pool", 21, "2026-11-03T10:00:00Z"), res("r2", "b", "pool", 28, "2026-11-03T10:00:00Z")]
    expect(ownEffectProblems(lines, rows, stockedAt(48))).toEqual([expect.objectContaining({ kind: "negative", inventory_item_id: "pool", demand: 49, available: -1 })])
    expect(ownEffectProblems(lines, rows, stockedAt(49))).toEqual([])
  })

  it("does NOT blame an honest order for a later cart that drove the pool below zero", () => {
    // H (21 units) reserved first on stocked 48; a paid racer P (30) reserved later: the level is now -3, but H fit when it reserved.
    const rows = [res("h", "a", "pool", 21, "2026-11-03T10:00:00Z"), res("p", "zz", "pool", 30, "2026-11-03T10:00:05Z")]
    expect(ownEffectProblems([line("a", "pool", 7, 3)], rows, stockedAt(48))).toEqual([])
  })

  it("blames the order that reserved after the others had used the stock", () => {
    const rows = [res("p", "zz", "pool", 30, "2026-11-03T10:00:00Z"), res("h", "a", "pool", 21, "2026-11-03T10:00:05Z")]
    expect(ownEffectProblems([line("a", "pool", 7, 3)], rows, stockedAt(48))).toEqual([expect.objectContaining({ demand: 21, available: -3 })])
  })

  it("judges only the location the order reserved from", () => {
    // loc_2 is far over from someone else's reservations, but this order reserved at loc_1 and fits there.
    const levelsTwo = new Map([["pool", [{ location_id: "loc_1", available: 0, stocked: 48 }, { location_id: "loc_2", available: -50, stocked: 10 }]]])
    const rows = [res("h", "a", "pool", 21, "2026-11-03T10:00:00Z", "loc_1"), res("x", "zz", "pool", 60, "2026-11-03T09:00:00Z", "loc_2")]
    expect(ownEffectProblems([line("a", "pool", 7, 3)], rows, levelsTwo)).toEqual([])
  })

  it("an order with no reservation left (fulfilled) has nothing to judge", () => {
    expect(ownEffectProblems([line("a", "pool", 7, 3)], [], stockedAt(0))).toEqual([])
  })
})

describe("holdsMoneyAtCompletion", () => {
  const session = (provider_id: string, status: string, data: Record<string, unknown> = {}) => ({ provider_id, status, data })
  it("is the house definition: authorized or captured, or a crypto session holding a transaction", () => {
    expect(holdsMoneyAtCompletion([session("pp_cashapp_default", "authorized")])).toBe(true)
    expect(holdsMoneyAtCompletion([session("pp_crypto_default", "pending", { tx: "0xabc" })])).toBe(true)
    expect(holdsMoneyAtCompletion([session("pp_cashapp_default", "pending")])).toBe(false)
    expect(holdsMoneyAtCompletion([])).toBe(false)
  })

  it("treats a pending OctoSwitch session as money held: the plugin confirms the card at Pay and completes with the session still pending", () => {
    expect(holdsMoneyAtCompletion([session("pp_octopay_native", "pending")])).toBe(true)
    expect(holdsMoneyAtCompletion([session("pp_octopay_native", "error")])).toBe(false)
  })

  it("counts OctoSwitch only when it is the session Medusa will authorize: the first processable one", () => {
    // completeCartWorkflow authorizes paymentSessions[0] of the processable sessions (validateCartPaymentsStep).
    expect(holdsMoneyAtCompletion([session("pp_cashapp_default", "pending"), session("pp_octopay_native", "pending")])).toBe(false)
    expect(holdsMoneyAtCompletion([session("pp_octopay_native", "pending"), session("pp_cashapp_default", "pending")])).toBe(true)
    // A leftover canceled or errored OctoSwitch session in front is not processable, so Cash App is the one authorized.
    expect(holdsMoneyAtCompletion([session("pp_octopay_native", "error"), session("pp_cashapp_default", "pending")])).toBe(false)
    expect(holdsMoneyAtCompletion([session("pp_octopay_native", "canceled"), session("pp_octopay_native", "pending")])).toBe(true)
  })
})
