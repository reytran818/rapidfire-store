import { MedusaError } from "@medusajs/framework/utils"
import { CART_LOCKED_MESSAGE } from "../../../modules/crypto-payment/lib/cart-lock"
import { applyReorderPlan, planReorder, reorderIntoCart } from "../reorder"
import { primeSnapshotMemory, resetSnapshotMemory } from "../snapshot-store"
import { order, row, snapshotOf } from "./fixtures"

describe("planReorder", () => {
  it("keeps a priced backorder purchasable without claiming it is physically stocked", () => {
    const snapshot = snapshotOf([row("BACKORDER")], [], ["BACKORDER_v1"])
    const previous = order("previous", { lines: [{ product: "BACKORDER", variant: "BACKORDER_v1", quantity: 3 }] })
    const live = new Map([["BACKORDER_v1", { price: 40, in_stock: false, purchasable: true, available: null }]])
    expect(planReorder(previous, snapshot, live)).toMatchObject({
      add: [expect.objectContaining({ variant_id: "BACKORDER_v1", quantity: 3 })],
      skipped: [],
    })
  })

  const rows = [
    row("A", { sizes: [{ id: "A_s", denomination: 0.125 }, { id: "A_l", denomination: 1 }] }),
    row("B"),
    row("C", { legacyId: "legacyC" }),
    row("SOLD_OUT"),
  ]
  const snap = snapshotOf(rows, [], ["SOLD_OUT_v1"])

  it("adds available lines and reports unavailable ones as skipped", () => {
    const o = order("o", {
      lines: [
        { product: "A", variant: "A_l", quantity: 2, title: "A" },
        { product: "SOLD_OUT", variant: "SOLD_OUT_v1", quantity: 1, title: "Sold Out" },
        { product: "ARCHIVED", variant: "ARCHIVED_v1", quantity: 1, title: "Archived" },
        { product: "A", variant: "deleted_variant", quantity: 1, title: "A" },
        { title: "Payment processing fee" },
      ],
    })
    const plan = planReorder(o, snap, null)
    expect(plan.add).toEqual([expect.objectContaining({ variant_id: "A_l", quantity: 2, product_id: "A" })])
    const reasons = Object.fromEntries(plan.skipped.map((s) => [s.title, s.reason]))
    expect(reasons["SOLD_OUT"]).toBe("out_of_stock")
    expect(reasons["Archived"]).toBe("no_longer_sold")
    expect(plan.skipped.some((s) => s.title === "Payment processing fee")).toBe(false)
  })

  it("matches legacy lines by legacy product id", () => {
    const o = order("o", { lines: [{ legacyProduct: "legacyC", legacyDenomination: 0.125, quantity: 3 }, { legacyProduct: "legacyGone", legacyDenomination: 1, title: "Old strain" }] })
    const plan = planReorder(o, snap, null)
    expect(plan.add).toEqual([expect.objectContaining({ variant_id: "C_v1", quantity: 3 })])
    expect(plan.skipped).toEqual([expect.objectContaining({ title: "Old strain", reason: "no_longer_sold" })])
  })

  it("uses live stock: skips a size that just sold out and trims partial stock", () => {
    const o = order("o", { lines: [{ product: "A", variant: "A_s", quantity: 5, title: "A" }, { product: "B", variant: "B_v1", quantity: 2, title: "B" }] })
    const live = new Map([
      ["A_s", { price: 40, in_stock: true, available: 3 }],
      ["B_v1", { price: 40, in_stock: false, available: 0 }],
    ])
    const plan = planReorder(o, snap, live)
    expect(plan.add).toEqual([expect.objectContaining({ variant_id: "A_s", quantity: 3 })])
    expect(plan.adjusted).toEqual([expect.objectContaining({ variant_id: "A_s", quantity: 3, requested: 5 })])
    expect(plan.skipped).toEqual([expect.objectContaining({ title: "B", reason: "out_of_stock", quantity: 2 })])
  })

  it("merges duplicate lines for the same size", () => {
    const o = order("o", { lines: [{ product: "B", variant: "B_v1", quantity: 1 }, { product: "B", variant: "B_v1", quantity: 2 }] })
    expect(planReorder(o, snap, null).add).toEqual([expect.objectContaining({ variant_id: "B_v1", quantity: 3 })])
  })
})

describe("applyReorderPlan", () => {
  const snap = snapshotOf([row("A"), row("B")])
  const o = order("o", { lines: ["A", "B"] })

  it("adds everything in one call when Medusa accepts it", async () => {
    const calls: unknown[][] = []
    const result = await applyReorderPlan(planReorder(o, snap, null), async (lines) => {
      calls.push(lines)
    })
    expect(calls).toHaveLength(1)
    expect(result.added.map((l) => l.variant_id)).toEqual(["A_v1", "B_v1"])
    expect(result.skipped).toEqual([])
  })

  it("retries line by line when the batch is refused and reports the refused line", async () => {
    const result = await applyReorderPlan(planReorder(o, snap, null), async (lines) => {
      if (lines.some((l) => l.variant_id === "B_v1")) throw new Error("no price for region")
    })
    expect(result.added.map((l) => l.variant_id)).toEqual(["A_v1"])
    expect(result.skipped).toEqual([expect.objectContaining({ title: "B", reason: "could_not_add" })])
  })

  it("does not call Medusa when nothing can be added", async () => {
    const addToCart = jest.fn()
    const empty = snapshotOf([row("A")], [], ["A_v1"])
    const result = await applyReorderPlan(planReorder(order("o", { lines: ["A"] }), empty, null), addToCart)
    expect(addToCart).not.toHaveBeenCalled()
    expect(result.skipped).toHaveLength(1)
  })
})

describe("reorderIntoCart refusals", () => {
  const lockedCart = {
    id: "cart_1",
    customer_id: "cus_1",
    payment_collection: { payment_sessions: [{ provider_id: "pp_crypto_crypto", data: { tx: "0xabc" } }] },
  }
  const paid = order("o", { customer: "cus_1", lines: ["A"] })
  const cancelled = order("o", { customer: "cus_1", status: "canceled", paid: false, lines: ["A"] })

  function refusal(rows: { orders: unknown[]; carts?: unknown[] }, cart_id?: string) {
    const graph = async ({ entity }: { entity: string }) => ({ data: entity === "order" ? rows.orders : rows.carts ?? [] })
    const scope = { resolve: () => ({ graph }) as never }
    return reorderIntoCart(scope, { customer_id: "cus_1", order_id: "o", cart_id, sales_channel_ids: ["sc_1"] }).then(
      () => { throw new Error("expected a refusal") },
      (error: MedusaError) => ({ type: error.type, code: error.code, message: error.message })
    )
  }

  beforeEach(() => primeSnapshotMemory(snapshotOf([row("A")]), Date.now()))
  afterEach(() => resetSnapshotMemory())

  const tagged = { type: MedusaError.Types.NOT_ALLOWED, code: "reorder_refused" }

  it("tags the cancelled-order refusal", async () => {
    expect(await refusal({ orders: [cancelled] })).toEqual({ ...tagged, message: "This order was cancelled before payment and cannot be reordered" })
  })

  it("tags the refusal for a locked given cart", async () => {
    expect(await refusal({ orders: [paid], carts: [lockedCart] }, "cart_1")).toEqual({ ...tagged, message: CART_LOCKED_MESSAGE })
  })

  it("tags the refusal for the customer's own locked open cart", async () => {
    expect(await refusal({ orders: [paid], carts: [lockedCart] })).toEqual({ ...tagged, message: CART_LOCKED_MESSAGE })
  })

  it("does not tag a missing order or cart", async () => {
    expect(await refusal({ orders: [] })).toEqual({ type: MedusaError.Types.NOT_FOUND, code: undefined, message: "Order not found" })
    expect(await refusal({ orders: [paid] }, "cart_1")).toEqual({ type: MedusaError.Types.NOT_FOUND, code: undefined, message: "Cart not found" })
  })
})
