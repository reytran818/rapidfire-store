import { DEAL_SEEDS, DealConfig } from "../config"
import { checkBundles } from "../guard"
import { BundleLineClaim, signBundleLine, verifyBundleLine } from "../sign"

const SECRET = "test-secret-test-secret"
const CART = "cart_1"

const deals = new Map<string, DealConfig>(DEAL_SEEDS.map((d) => [d.id, { ...d, status: "active" } as DealConfig]))

function line(over: Partial<BundleLineClaim> & { unit_price?: number; is_custom_price?: boolean; tamper?: (m: Record<string, unknown>) => void } = {}) {
  const claim: BundleLineClaim = {
    cart_id: CART,
    instance_id: "bdl_1",
    deal_id: "extracts-3g",
    variation_index: 0,
    variant_id: "v1",
    quantity: 1,
    unit_cents: 2000,
    bundle_units: 3,
    bundle_total_cents: 6000,
    deal_version: "0",
    ...over,
  }
  const meta: Record<string, unknown> = {
    instance_id: claim.instance_id,
    deal_id: claim.deal_id,
    variation_index: claim.variation_index,
    bundle_units: claim.bundle_units,
    bundle_total_cents: claim.bundle_total_cents,
    deal_version: claim.deal_version,
    sig: signBundleLine(claim, SECRET),
  }
  over.tamper?.(meta)
  return {
    variant_id: claim.variant_id,
    quantity: claim.quantity,
    unit_price: over.unit_price ?? claim.unit_cents / 100,
    is_custom_price: over.is_custom_price ?? true,
    metadata: { bundle: meta },
  }
}

const whole = () => [line({ variant_id: "v1" }), line({ variant_id: "v2" }), line({ variant_id: "v3" })]
const check = (items: unknown[], d = deals, mode?: "live" | "settled", repriced?: Map<string, number | null>) =>
  checkBundles({ cartId: CART, items: items as never, deals: d, secret: SECRET, mode, repriced })

describe("signing", () => {
  it("verifies its own signature and nothing else", () => {
    const claim: BundleLineClaim = { cart_id: "c", instance_id: "i", deal_id: "d", variation_index: 0, variant_id: "v", quantity: 1, unit_cents: 100, bundle_units: 1, bundle_total_cents: 100, deal_version: "0" }
    const sig = signBundleLine(claim, SECRET)
    expect(verifyBundleLine(claim, sig, SECRET)).toBe(true)
    expect(verifyBundleLine({ ...claim, quantity: 2 }, sig, SECRET)).toBe(false)
    expect(verifyBundleLine({ ...claim, unit_cents: 99 }, sig, SECRET)).toBe(false)
    expect(verifyBundleLine({ ...claim, cart_id: "other" }, sig, SECRET)).toBe(false)
    expect(verifyBundleLine(claim, "x".repeat(64), SECRET)).toBe(false)
    expect(verifyBundleLine(claim, undefined, SECRET)).toBe(false)
    expect(verifyBundleLine(claim, sig, "another-secret-another-secret")).toBe(false)
  })
})

describe("checkBundles", () => {
  it("passes a whole signed bundle and a cart without bundles", () => {
    expect(check(whole()).ok).toBe(true)
    expect(check([{ variant_id: "x", quantity: 2, unit_price: 10, is_custom_price: false, metadata: {} }]).ok).toBe(true)
    expect(check([]).ok).toBe(true)
  })

  it("refuses a custom price that is not a signed bundle line (forged or stripped metadata)", () => {
    expect(check([{ variant_id: "x", quantity: 1, unit_price: 1, is_custom_price: true, metadata: {} }]).ok).toBe(false)
    expect(check([line({ tamper: (m) => (m.sig = "0".repeat(64)) })]).ok).toBe(false)
  })

  it("refuses a changed quantity or price on a bundle line", () => {
    const items = whole()
    items[0].quantity = 3
    expect(check(items).ok).toBe(false)
    const cheaper = whole()
    cheaper[1].unit_price = 0.01
    expect(check(cheaper).ok).toBe(false)
  })

  it("refuses an incomplete bundle (a line was removed)", () => {
    expect(check(whole().slice(0, 2))).toEqual({ ok: false, message: "A deal bundle in your cart is incomplete or has changed. Remove it and build it again from the Deals page." })
  })

  it("refuses a bundle of a deal that is now a draft or gone", () => {
    const drafted = new Map(deals)
    drafted.set("extracts-3g", { ...deals.get("extracts-3g")!, status: "draft" })
    expect(check(whole(), drafted)).toEqual({ ok: false, message: "A deal in your cart is no longer available. Remove it to continue." })
    expect(check(whole(), new Map()).ok).toBe(false)
  })

  it("a forged bundle label on an ordinary line is harmless, and two bundles are checked apart", () => {
    const plain = { variant_id: "z", quantity: 1, unit_price: 5, is_custom_price: false, metadata: { bundle: { instance_id: "x", sig: "nope" } } }
    expect(check([plain]).ok).toBe(true)
    const second = [
      line({ instance_id: "bdl_2", variant_id: "v1" }),
      line({ instance_id: "bdl_2", variant_id: "v2" }),
      line({ instance_id: "bdl_2", variant_id: "v3" }),
    ]
    expect(check([...whole(), ...second]).ok).toBe(true)
    expect(check([...whole(), ...second.slice(0, 2)]).ok).toBe(false)
  })

  it("a line of one variant with quantity 2 counts as 2 units", () => {
    const items = [
      line({ variant_id: "v1", quantity: 2, unit_cents: 2000, bundle_units: 3, bundle_total_cents: 6000 }),
      line({ variant_id: "v2", quantity: 1, unit_cents: 2000, bundle_units: 3, bundle_total_cents: 6000 }),
    ]
    expect(check(items).ok).toBe(true)
  })
})

describe("checkBundles: edited deals, the bag limit and settled (paid) carts", () => {
  const edited = new Map(deals)
  edited.set("extracts-3g", { ...deals.get("extracts-3g")!, updated_at: new Date(5000) })
  const draft = new Map(deals)
  draft.set("extracts-3g", { ...deals.get("extracts-3g")!, status: "draft" })

  it("an unpaid bag is refused after the deal was edited since the bundle was priced", () => {
    expect(check(whole(), edited)).toEqual({ ok: false, message: "A deal in your cart changed after you added it. Remove the bundle and build it again from the Deals page." })
    expect(check(whole(), deals).ok).toBe(true)
  })

  it("a settled (money moved) bag ignores a deal that is draft, gone or edited, but not tampering", () => {
    expect(check(whole(), draft, "settled").ok).toBe(true)
    expect(check(whole(), new Map(), "settled").ok).toBe(true)
    expect(check(whole(), edited, "settled").ok).toBe(true)
    expect(check(whole().slice(0, 2), deals, "settled").ok).toBe(false)
    const forged = whole()
    forged[0].unit_price = 0.01
    expect(check(forged, deals, "settled").ok).toBe(false)
  })

  it("more than 5 bundles in one bag is refused (live), however they got there", () => {
    const six = Array.from({ length: 6 }, (_, i) =>
      ["a", "b", "c"].map((v) => line({ instance_id: `bdl_${i}`, variant_id: v }))
    ).flat()
    expect(check(six)).toEqual({ ok: false, message: "A cart can hold at most 5 deal bundles. Remove one to continue." })
    expect(check(six.slice(0, 15)).ok).toBe(true)
  })
})

describe("checkBundles: today's catalog price (live carts only)", () => {
  const CHANGED = "A deal in your cart changed after you added it. Remove the bundle and build it again from the Deals page."

  it("passes when today's price equals the signed total, refuses when it differs either way", () => {
    expect(check(whole(), deals, "live", new Map([["bdl_1", 6000]])).ok).toBe(true)
    expect(check(whole(), deals, "live", new Map([["bdl_1", 6500]]))).toEqual({ ok: false, message: CHANGED })
    expect(check(whole(), deals, "live", new Map([["bdl_1", 5500]]))).toEqual({ ok: false, message: CHANGED })
  })

  it("a bundle that can no longer be priced (null) is refused as changed", () => {
    expect(check(whole(), deals, "live", new Map([["bdl_1", null]]))).toEqual({ ok: false, message: CHANGED })
  })

  it("settled carts never look at today's price", () => {
    expect(check(whole(), deals, "settled", new Map([["bdl_1", 6500]])).ok).toBe(true)
  })

  it("an instance that was not repriced is judged by the other checks only", () => {
    expect(check(whole(), deals, "live", new Map()).ok).toBe(true)
  })
})
