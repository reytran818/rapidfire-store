import { buildSnapshot } from "../snapshot"
import { isCancelledBeforePayment, isPaidOrder, isVerifiedPaidOrder, resolveLine } from "../orders"
import { availabilityFor, DAY, NOW, order, row, snapshotOf } from "./fixtures"

describe("order payment rules", () => {
  it("requires capture facts instead of completed collection flags or legacy metadata", () => {
    expect(isVerifiedPaidOrder(order("a", { lines: ["x"] }))).toBe(true)
    expect(isVerifiedPaidOrder(order("b", { paid: false, lines: ["x"] }))).toBe(false)
    const legacy = order("c", { paid: false, legacyPaid: true, lines: ["x"] })
    expect(isVerifiedPaidOrder(legacy)).toBe(false)
  })

  it("never treats buyer-supplied legacy payment metadata as proof of payment", () => {
    const forged = { ...order("native", { paid: false, legacyPaid: true, lines: ["x"] }), custom_display_id: null }
    expect(isPaidOrder(forged)).toBe(false)
    expect(isPaidOrder({ ...forged, custom_display_id: "42", metadata: {
      ...forged.metadata, legacy_order_id: "legacy_42", legacy_order_number: "41",
    } })).toBe(false)
    expect(isPaidOrder({ ...forged, custom_display_id: "42", metadata: {
      ...forged.metadata, legacy_order_id: "legacy_42", legacy_order_number: "42",
    } })).toBe(true)
  })

  it("cancelled before payment: cancelled and never paid", () => {
    expect(isCancelledBeforePayment(order("a", { status: "canceled", paid: false, lines: ["x"] }))).toBe(true)
    // paid, then cancelled later (an imported paid order): not "before payment"
    expect(isCancelledBeforePayment(order("b", { status: "canceled", paid: true, lines: ["x"] }))).toBe(false)
    expect(isCancelledBeforePayment(order("c", { status: "pending", paid: false, lines: ["x"] }))).toBe(false)
  })
})

describe("snapshot from paid orders", () => {
  const rows = [row("A"), row("B"), row("C"), row("D")]

  it("counts only paid orders for popularity and co-purchase", () => {
    const orders = [
      order("1", { lines: ["A", "B"] }),
      order("2", { lines: ["A", "B"] }),
      // unpaid pending order and a cancelled-before-payment order never count
      order("3", { status: "pending", paid: false, lines: ["A", "C"] }),
      order("4", { status: "canceled", paid: false, lines: ["A", "C"] }),
    ]
    const snap = snapshotOf(rows, orders)
    expect(snap.paid_order_count).toBe(2)
    expect(snap.co.A.map((e) => e.id)).toEqual(["B"])
    expect(snap.co.C).toBeUndefined()
    expect(snap.popularity.C).toBeUndefined()
  })

  it("excludes two zero-total drafts from popularity and co-purchase evidence", () => {
    const drafts = ["1", "2"].map(id => ({
      ...order(id, { status: "draft", customer: `cus_${id}`, lines: ["A", "B"] }),
      total: 0,
      payment_collections: [],
    }))
    // The shared payment rule accepts known free orders; drafts still are not purchases.
    expect(drafts.every(isVerifiedPaidOrder)).toBe(true)
    const snap = snapshotOf(rows, drafts)
    expect(snap.paid_order_count).toBe(0)
    expect(snap.popularity).toEqual({})
    expect(snap.co).toEqual({})

    const placed = snapshotOf(rows, drafts.map(draft => ({ ...draft, status: "pending" })))
    expect(placed.paid_order_count).toBe(2)
    expect(placed.co.A?.[0]).toMatchObject({ id: "B", count: 2 })
  })

  it("includes orders cancelled after payment (imported paid orders)", () => {
    const orders = [
      order("1", { status: "canceled", paid: true, lines: ["A", "B"] }),
      order("2", { lines: ["A", "B"] }),
    ]
    expect(snapshotOf(rows, orders).co.A?.[0]).toMatchObject({ id: "B", count: 2 })
  })

  it("includes imported legacy lines that only carry a legacy product id", () => {
    const legacyRows = [
      row("A", { legacyId: "legacyA", sizes: [{ id: "A_small", denomination: 0.125 }, { id: "A_big", denomination: 0.5 }] }),
      row("B", { legacyId: "legacyB" }),
    ]
    const orders = [
      // legacy lines: no product_id, no variant_id, matched by metadata.legacy_product_id
      order("1", { lines: [{ legacyProduct: "legacyA", legacyDenomination: 0.5 }, { legacyProduct: "legacyB", legacyDenomination: 0.125 }] }),
      order("2", { lines: [{ legacyProduct: "legacyA", legacyDenomination: 0.125 }, { product: "B", variant: "B_v1" }] }),
    ]
    const snap = snapshotOf(legacyRows, orders)
    expect(snap.legacy_ids).toEqual({ legacyA: "A", legacyB: "B" })
    expect(snap.co.A?.[0]).toMatchObject({ id: "B", count: 2 })
  })

  it("ignores orders outside the order window and lines without a published product", () => {
    const orders = [
      order("1", { daysAgo: 800, lines: ["A", "B"] }),
      order("2", { lines: ["A", "B", { title: "Payment processing fee" }, "GONE"] }),
      order("3", { lines: ["A", "B"] }),
    ]
    const snap = snapshotOf(rows, orders)
    expect(snap.co.A?.[0].count).toBe(2)
    expect(snap.products.GONE).toBeUndefined()
  })

  it("indexes only products in the store's sales channel and computes stock and price", () => {
    const other = { ...row("OTHER"), sales_channels: [{ id: "sc_other" }] }
    const oos = row("OOS", { sizes: [{ id: "OOS_v1", denomination: 0.125, price: 50 }] })
    const snap = buildSnapshot({
      now: NOW,
      products: [row("A", { sizes: [{ id: "A1", denomination: 0.25, price: 80 }, { id: "A2", denomination: 0.125, price: 45 }] }), other, oos],
      orders: [],
      availability: { A1: 5, A2: 0, OOS_v1: 0 },
      currency_code: "usd",
      region_id: "reg",
      sales_channel_id: "sc_1",
    })
    expect(snap.products.OTHER).toBeUndefined()
    expect(snap.products.A.variants.map((v) => v.id)).toEqual(["A2", "A1"]) // sorted by size
    expect(snap.products.A.from_price).toBe(80) // lowest IN-STOCK price
    expect(snap.products.OOS.in_stock).toBe(false)
    expect(snap.products.OOS.from_price).toBe(50)
  })
})

describe("resolveLine", () => {
  const snap = snapshotOf(
    [row("A", { legacyId: "legacyA", sizes: [{ id: "A_s", denomination: 0.125 }, { id: "A_l", denomination: 1 }] })],
    []
  )

  it("keeps native lines and falls back to denomination when the variant is gone", () => {
    expect(resolveLine({ product_id: "A", variant_id: "A_l", quantity: 2 }, snap)).toMatchObject({ product_id: "A", variant_id: "A_l", quantity: 2 })
    const stale = resolveLine({ product_id: "A", variant_id: "deleted", metadata: { legacy_denomination: 1 } }, snap)
    expect(stale?.variant_id).toBe("A_l")
  })

  it("reads the quantity from detail.quantity when quantity is null (Medusa order query quirk)", () => {
    const line = resolveLine({ product_id: "A", variant_id: "A_s", quantity: null, detail: { quantity: 3 } }, snap)
    expect(line?.quantity).toBe(3)
  })

  it("matches a legacy line by legacy product id and denomination", () => {
    const line = resolveLine({ title: "x", metadata: { legacy_product_id: "legacyA", legacy_denomination: 0.125 } }, snap)
    expect(line).toMatchObject({ product_id: "A", variant_id: "A_s" })
  })

  it("returns null for fee lines and unknown legacy products", () => {
    expect(resolveLine({ title: "Payment processing fee", metadata: {} }, snap)).toBeNull()
    expect(resolveLine({ metadata: { legacy_product_id: "nope" } }, snap)).toBeNull()
  })
})

describe("availabilityFor fixture", () => {
  it("is used by snapshotOf", () => {
    expect(availabilityFor([row("A")])).toEqual({ A_v1: 10 })
    expect(DAY).toBe(86_400_000)
  })
})
