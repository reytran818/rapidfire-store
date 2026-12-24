import { bandCents, earnBasisCents, earnCents, earningTarget as targetFromObservations, nextEarningStep, previewEarnCents, tierFor } from "../lib/earn"
import { DEFAULT_EARN_TIERS, normaliseTiers, resolveSettings } from "../lib/settings"

// Earlier regression tables describe matching observations. Make that attribution explicit in the fixture.
function earningTarget(input: {
  earnedCents: number; itemValueCents: number; basisCents: number; capturedCents: number; canceled: boolean
  orderTotalCents: number; refundedCents: number; refundedNonItemCents: number; returnedItemCents?: number
  lastCapturedAt: Date | null; holdDays: number
}) {
  const returned = input.returnedItemCents ?? 0
  const cashItems = Math.max(0, input.refundedCents - input.refundedNonItemCents)
  const overlap = Math.min(returned, cashItems)
  return targetFromObservations({ ...input,
    shippingCents: input.refundedNonItemCents, taxCents: 0, storeCreditCents: input.itemValueCents - input.basisCents,
    returns: returned ? [{ id: "matched", valueCents: returned, receivedCents: returned }] : [],
    refunds: input.refundedCents ? [{ id: "cash", amountCents: input.refundedCents, allocation: {
      items_cents: cashItems, shipping_cents: Math.min(input.refundedCents, input.refundedNonItemCents), tax_cents: 0,
      return_links: overlap ? [{ return_item_id: "matched", amount_cents: overlap }] : [],
    } }] : [],
  })
}

describe("earn basis", () => {
  it("is the item subtotal after discounts and after store credit, shipping and tax excluded", () => {
    expect(earnBasisCents({ itemSubtotalCents: 10_000, discountSubtotalCents: 1_000, storeCreditCents: 0 })).toBe(9_000)
    expect(earnBasisCents({ itemSubtotalCents: 10_000, discountSubtotalCents: 1_000, storeCreditCents: 2_500 })).toBe(6_500)
  })
  it("never goes below zero", () => {
    expect(earnBasisCents({ itemSubtotalCents: 1_000, discountSubtotalCents: 5_000, storeCreditCents: 0 })).toBe(0)
    expect(earnBasisCents({ itemSubtotalCents: 1_000, discountSubtotalCents: 0, storeCreditCents: 9_000 })).toBe(0)
  })
  it("picks the tier band on the subtotal after discounts but before store credit", () => {
    expect(bandCents(10_000, 1_000)).toBe(9_000)
  })
})

describe("earn tiers (old app: 1.5 / 2 / 3 / 5 percent)", () => {
  const rateAt = (cents: number) => tierFor(DEFAULT_EARN_TIERS, cents).rate_percent
  it("uses the band that holds the amount, edges included", () => {
    expect(rateAt(0)).toBe(1.5)
    expect(rateAt(9_899)).toBe(1.5)
    expect(rateAt(9_900)).toBe(2)
    expect(rateAt(14_899)).toBe(2)
    expect(rateAt(14_900)).toBe(3)
    expect(rateAt(24_899)).toBe(3)
    expect(rateAt(24_900)).toBe(5)
    expect(rateAt(1_000_000)).toBe(5)
  })
})

describe("earnCents", () => {
  it("rounds half up to the cent", () => {
    expect(earnCents(10_000, 1.5)).toBe(150)
    expect(earnCents(9_999, 1.5)).toBe(150) // 149.985 -> 150
    expect(earnCents(1_033, 1.5)).toBe(15) // 15.495 -> 15
    expect(earnCents(1_034, 1.5)).toBe(16) // 15.51 -> 16
    expect(earnCents(10_100, 1.5)).toBe(152) // 151.5 -> 152 (half up)
  })
  it("applies the multiplier exactly", () => {
    expect(earnCents(10_000, 2, 50)).toBe(100)
    expect(earnCents(10_000, 1.5, 50)).toBe(75)
    expect(earnCents(9_999, 5, 100)).toBe(500) // 499.95
  })
  it("pays nothing on a zero basis, zero rate or zero multiplier", () => {
    expect(earnCents(0, 5)).toBe(0)
    expect(earnCents(10_000, 0)).toBe(0)
    expect(earnCents(10_000, 5, 0)).toBe(0)
    expect(earnCents(-5, 5)).toBe(0)
  })
  it("stays exact for large baskets", () => {
    expect(earnCents(900_000_000, 5)).toBe(45_000_000)
  })
})

describe("previewEarnCents", () => {
  it("previews the cash back for the bag from the same rules", () => {
    const preview = previewEarnCents({
      itemSubtotalCents: 15_000,
      discountSubtotalCents: 0,
      storeCreditCents: 0,
      tiers: DEFAULT_EARN_TIERS,
      multiplierPercent: 100,
    })
    expect(preview).toEqual({ cents: 450, ratePercent: 3 })
  })
  it("earns nothing on the part paid with credit", () => {
    const preview = previewEarnCents({
      itemSubtotalCents: 15_000,
      discountSubtotalCents: 0,
      storeCreditCents: 5_000,
      tiers: DEFAULT_EARN_TIERS,
      multiplierPercent: 100,
    })
    expect(preview.cents).toBe(300) // band 150 -> 3%, on 100.00
  })
})

describe("earningTarget (paid, refund share, cancel, hold)", () => {
  const paidAt = new Date("2026-10-01T12:00:00Z")
  const base = {
    earnedCents: 300,
    basisCents: 10_000,
    itemValueCents: 10_000,
    canceled: false,
    orderTotalCents: 11_299,
    capturedCents: 11_299,
    refundedCents: 0,
    refundedNonItemCents: 1_299,
    lastCapturedAt: paidAt,
    holdDays: 0,
  }
  it("uses the item value before credit as the refund denominator", () => {
    const t = earningTarget({ ...base, earnedCents: 120, basisCents: 6000, itemValueCents: 10000, orderTotalCents: 6000, capturedCents: 6000, refundedCents: 5000, refundedNonItemCents: 0, returnedItemCents: 5000 })
    expect(t.targetNetCents).toBe(60)
  })
  it("excludes refunded shipping when half the items of a credit-paid order are returned", () => {
    const t = earningTarget({
      ...base,
      earnedCents: 120,
      basisCents: 6_000,
      itemValueCents: 10_000,
      orderTotalCents: 7_299,
      capturedCents: 7_299,
      refundedCents: 6_299,
      returnedItemCents: 5_000,
    })
    expect(t.refundedRatio).toBe(0.5)
    expect(t.targetNetCents).toBe(60)
  })
  it("excludes shipping and tax from a cash-refund fallback with no recorded returns", () => {
    const t = earningTarget({ ...base, refundedCents: 6_599, refundedNonItemCents: 1_599 })
    expect(t.refundedRatio).toBe(0.5)
    expect(t.targetNetCents).toBe(150)
  })
  it("uses recorded item returns even when the cash refund is smaller", () => {
    const t = earningTarget({ ...base, refundedCents: 1_299, returnedItemCents: 5_000 })
    expect(t.targetNetCents).toBe(150)
  })
  it("reverses everything when all captured cash is refunded without item returns", () => {
    const t = earningTarget({
      ...base,
      earnedCents: 120,
      basisCents: 6_000,
      itemValueCents: 10_000,
      orderTotalCents: 6_000,
      capturedCents: 6_000,
      refundedCents: 6_000,
      refundedNonItemCents: 0,
    })
    expect(t.refundedRatio).toBe(1)
    expect(t.targetNetCents).toBe(0)
  })
  it("is paid only when the whole total is captured", () => {
    expect(earningTarget(base).paid).toBe(true)
    expect(earningTarget({ ...base, capturedCents: 0 }).paid).toBe(false)
    expect(earningTarget({ ...base, capturedCents: 11_298 }).paid).toBe(false)
  })
  it("a cancelled order earns nothing, even when captured", () => {
    const t = earningTarget({ ...base, canceled: true })
    expect(t.paid).toBe(false)
    expect(t.targetNetCents).toBe(0)
  })
  it("a half refund of the items takes half the cash back", () => {
    const t = earningTarget({ ...base, refundedCents: 5_000 + 1_299 })
    expect(t.refundedRatio).toBe(0.5)
  })
  it("a refund of exactly half the item value reverses half", () => {
    const t = earningTarget({ ...base, refundedCents: 5_000, refundedNonItemCents: 0 })
    expect(t.targetNetCents).toBe(150)
  })
  it("a shipping-only refund changes nothing", () => {
    const t = earningTarget({ ...base, refundedCents: 1_299 })
    expect(t.targetNetCents).toBe(300)
  })
  it("refunding all the item value reverses it all", () => {
    const t = earningTarget({ ...base, refundedCents: 11_299 })
    expect(t.targetNetCents).toBe(0)
  })
  it("returned items count at their value", () => {
    const t = earningTarget({ ...base, refundedCents: 0, returnedItemCents: 2_500 })
    expect(t.targetNetCents).toBe(225)
  })
  it("releases after the hold days counted from the last capture", () => {
    const t = earningTarget({ ...base, holdDays: 7 })
    expect(t.releaseAt?.toISOString()).toBe("2026-10-08T12:00:00.000Z")
    expect(earningTarget({ ...base, holdDays: 0 }).releaseAt?.toISOString()).toBe(paidAt.toISOString())
    expect(earningTarget({ ...base, capturedCents: 0 }).releaseAt).toBeNull()
  })
})

describe("nextEarningStep", () => {
  it("writes nothing while pending", () => {
    expect(nextEarningStep({ targetNetCents: 300, appliedCents: 0, released: false }).deltaCents).toBe(0)
  })
  it("credits the target on release, then only the difference", () => {
    expect(nextEarningStep({ targetNetCents: 300, appliedCents: 0, released: true }).deltaCents).toBe(300)
    expect(nextEarningStep({ targetNetCents: 300, appliedCents: 300, released: true }).deltaCents).toBe(0)
    expect(nextEarningStep({ targetNetCents: 150, appliedCents: 300, released: true }).deltaCents).toBe(-150)
    expect(nextEarningStep({ targetNetCents: 0, appliedCents: 300, released: true }).deltaCents).toBe(-300)
  })
})

describe("settings", () => {
  it("defaults to off, with the old app's rates and a $50 minimum", () => {
    const s = resolveSettings(null)
    expect(s.program_enabled).toBe(false)
    expect(s.earn_tiers).toEqual(DEFAULT_EARN_TIERS)
    expect(s.min_redeem_order_cents).toBe(5_000)
    expect(s.hold_days).toBe(0)
    expect(s.max_redeem_percent).toBe(100)
  })
  it("rejects unusable tiers and falls back to the defaults", () => {
    expect(normaliseTiers([])).toBeNull()
    expect(normaliseTiers([{ from_cents: 100, rate_percent: 1 }])).toBeNull() // must start at 0
    expect(normaliseTiers([{ from_cents: 0, rate_percent: 101 }])).toBeNull()
    expect(normaliseTiers([{ from_cents: 0, rate_percent: 1 }, { from_cents: 0, rate_percent: 2 }])).toBeNull()
    expect(resolveSettings({ earn_tiers: "x" }).earn_tiers).toEqual(DEFAULT_EARN_TIERS)
  })
  it("sorts tiers and keeps valid numbers", () => {
    const tiers = normaliseTiers([{ from_cents: 5_000, rate_percent: 2 }, { from_cents: 0, rate_percent: 1 }])
    expect(tiers).toEqual([{ from_cents: 0, rate_percent: 1 }, { from_cents: 5_000, rate_percent: 2 }])
  })
})


describe("exact allocated refund targets", () => {
  const base = {
    earnedCents: 120, basisCents: 6000, itemValueCents: 10000,
    canceled: false, orderTotalCents: 8299, capturedCents: 8299,
    refundedCents: 0, refundedNonItemCents: 0,
    lastCapturedAt: new Date("2026-10-01T12:00:00Z"), holdDays: 0,
  }
  it.each([
    ["items only", 5000, 0, 0, 60],
    ["shipping only", 1299, 1299, 0, 120],
    ["tax only", 1000, 1000, 0, 120],
    ["items and shipping", 6299, 1299, 0, 60],
    ["items and tax", 6000, 1000, 0, 60],
    ["items, shipping and tax", 7299, 2299, 0, 60],
    ["first partial item refund", 2500, 0, 0, 90],
    ["second partial item refund", 5000, 0, 0, 60],
    ["recorded return and later cash refund", 5000, 0, 2500, 60],
    ["same return and refund", 2500, 0, 2500, 90],
    ["return exceeds cash", 2500, 0, 5000, 60],
    ["full cash without returns", 8299, 2299, 0, 0],
    ["full cash with returns", 8299, 2299, 2500, 0],
    ["half-cent boundary", 4875, 0, 4875, 62],
    ["just below boundary", 4876, 0, 4876, 61],
    ["just above boundary", 4874, 0, 4874, 62],
  ])("%s", (_name, refundedCents, refundedNonItemCents, returnedItemCents, expected) => {
    expect(earningTarget({ ...base, refundedCents, refundedNonItemCents, returnedItemCents }).targetNetCents).toBe(expected)
  })
  it.each([0, 2500, 5000, 8299])("cancellation remains reversed after %i refunded cents", (refundedCents) => {
    expect(earningTarget({ ...base, canceled: true, refundedCents }).targetNetCents).toBe(0)
  })
  it("uses the same denominator without applied credit", () => {
    expect(earningTarget({ ...base, earnedCents: 200, basisCents: 10000, orderTotalCents: 12299,
      capturedCents: 12299, refundedCents: 5000 }).targetNetCents).toBe(100)
    expect(earningTarget({ ...base, earnedCents: 200, basisCents: 10000, orderTotalCents: 12299,
      capturedCents: 12299, refundedCents: 4875 }).targetNetCents).toBe(103)
  })
})
