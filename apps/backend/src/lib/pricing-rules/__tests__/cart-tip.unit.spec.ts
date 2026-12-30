import { TIP_CATEGORY_ALLOW_LIST, chooseTip, linesKey, tipLabel, type TipCandidate, type TipCart } from "../cart-tip"
import { DEFAULT_CART_TIP, cartTipSettings } from "../cart-tip-settings"

const rule = (operator: string, value: string) => ({ attribute: "item_total", operator, value })
const PRICES = [
  { currency_code: "usd", amount: 12.99, price_rules: [] },
  { currency_code: "usd", amount: 3.99, price_rules: [rule("gte", "99"), rule("lt", "149")] },
  { currency_code: "usd", amount: 0, price_rules: [rule("gte", "149")] },
]
// An independent copy of the store's tiers, written the plain way, to check the figures against.
const tierCents = (itemCents: number) => (itemCents >= 14900 ? 0 : itemCents >= 9900 ? 399 : 1299)

const cartOf = (itemCents: number, over: Partial<TipCart> = {}): TipCart => ({
  currency_code: "usd", item_total_cents: itemCents, shipping_cents: tierCents(itemCents), total_cents: itemCents + tierCents(itemCents),
  lines: { var_a: 1 }, line_category_ids: ["cat_edibles"], shipping_option_count: 1, has_promotion: false, has_credit_line: false,
  has_automatic_promotion: false, completed: false, tax_inclusive: true,
  line_inventory_item_ids: ["inv_line"], customer_group_count: 0, ...over,
})
const candidate = (id: string, cents: number, over: Partial<TipCandidate> = {}): TipCandidate => ({
  variant_id: id, product_id: `prod_${id}`, handle: `h-${id}`, title: `Item ${id}`, size_label: "1 unit", thumbnail: null,
  category_ids: ["cat_edibles"], category_handles: ["accessories"], unit: "unit", price_cents: cents, currency_code: "usd",
  tax_inclusive: true, stock: 5, manage_inventory: true, allow_backorder: false,
  inventory_item_ids: [`inv_${id}`], priced_for_everyone: true, ...over,
})

describe("chooseTip", () => {
  it("quotes the true change of the total (the brief's example: add $12, total up $3)", () => {
    const tip = chooseTip(cartOf(9000), PRICES, [candidate("c1", 1200)], DEFAULT_CART_TIP)!
    expect(tip).toMatchObject({ price_cents: 1200, shipping_from_cents: 1299, shipping_to_cents: 399, total_change_cents: 300, total_now_cents: 10299, total_after_cents: 10599 })
  })

  it("after adding, the shown total equals the real total, over many carts and prices", () => {
    let quoted = 0
    for (let item = 100; item < 20000; item += 37) {
      for (const price of [100, 399, 650, 1200, 1999, 2500]) {
        const tip = chooseTip(cartOf(item), PRICES, [candidate("x", price)], DEFAULT_CART_TIP)
        const after = item + price
        const real = after + tierCents(after)
        if (!tip) {
          // nothing is shown exactly when the addition does not lower the fee
          expect(tierCents(after) < tierCents(item)).toBe(false)
          continue
        }
        quoted++
        expect(tip.total_after_cents).toBe(real)
        expect(tip.total_change_cents).toBe(real - (item + tierCents(item)))
        expect(tip.shipping_to_cents).toBeLessThan(tip.shipping_from_cents)
      }
    }
    expect(quoted).toBeGreaterThan(100)
  })

  it("uses the exact cent at the $99 boundary: $98.99 + $0.01 reaches it, $98.98 + $0.01 does not", () => {
    expect(chooseTip(cartOf(9899), PRICES, [candidate("c", 1)], DEFAULT_CART_TIP)).toMatchObject({ shipping_to_cents: 399, total_after_cents: 10299 })
    expect(chooseTip(cartOf(9898), PRICES, [candidate("c", 1)], DEFAULT_CART_TIP)).toBeNull()
  })

  it("shows nothing when it cannot be proven", () => {
    const base = cartOf(9000)
    const c = [candidate("c1", 1200)]
    const none = (over: Partial<TipCart>) => expect(chooseTip({ ...base, ...over }, PRICES, c, DEFAULT_CART_TIP)).toBeNull()
    none({ has_promotion: true })
    none({ has_credit_line: true })
    none({ has_automatic_promotion: true })
    none({ completed: true })
    none({ shipping_option_count: 2 })
    none({ tax_inclusive: null })
    none({ total_cents: base.total_cents + 1 }) // something else is in the total
    none({ shipping_cents: 399 }) // stored fee is not the tier for these items: stale
    none({ shipping_cents: 0, total_cents: 9000 })
    expect(chooseTip(base, [], c, DEFAULT_CART_TIP)).toBeNull()
    expect(chooseTip(base, [{ currency_code: "usd", amount: 3.99, price_rules: [rule("gt", "99")] }], c, DEFAULT_CART_TIP)).toBeNull()
    expect(chooseTip(base, PRICES, c, { ...DEFAULT_CART_TIP, enabled: false })).toBeNull()
  })

  it("never suggests something unsafe, unavailable or excluded", () => {
    const base = cartOf(9000)
    const ask = (c: TipCandidate, settings = DEFAULT_CART_TIP) => chooseTip(base, PRICES, [c], settings)
    expect(ask(candidate("ok", 1200))).not.toBeNull()
    expect(ask(candidate("ok", 2600))).toBeNull() // above the highest price
    expect(ask(candidate("ok", 1200, { stock: 0 }))).toBeNull()
    expect(ask(candidate("ok", 1200, { stock: null }))).toBeNull()
    expect(ask(candidate("ok", 1200, { allow_backorder: true }))).toBeNull()
    expect(ask(candidate("ok", 1200, { manage_inventory: false }))).toBeNull()
    expect(ask(candidate("var_a", 1200))).toBeNull() // already in the cart
    expect(ask(candidate("ok", 1200, { tax_inclusive: false }))).toBeNull()
    expect(ask(candidate("ok", 1200, { currency_code: "eur" }))).toBeNull()
    expect(ask(candidate("ok", 1200), { ...DEFAULT_CART_TIP, excluded_product_handles: ["H-OK"] })).toBeNull()
    expect(ask(candidate("ok", 1200), { ...DEFAULT_CART_TIP, excluded_category_handles: ["Accessories"] })).toBeNull()
    expect(ask(candidate("ok", 1200), { ...DEFAULT_CART_TIP, max_price_cents: 1200 })).not.toBeNull()
  })

  it("never suggests a weighed product or one from a category that counts toward a purchase limit", () => {
    const base = cartOf(9000)
    for (const bad of [
      candidate("w", 1200, { unit: "g" }), candidate("w", 1200, { unit: "oz" }),
      candidate("w", 1200, { category_handles: ["flower"] }), candidate("w", 1200, { category_handles: ["pre-rolls"] }),
      candidate("w", 1200, { category_handles: ["vapes"] }), candidate("w", 1200, { category_handles: ["extracts"] }),
      candidate("w", 1200, { category_handles: ["edibles"] }), // edibles count toward the combined limit
      candidate("w", 1200, { category_handles: ["brand-new-category"] }), // unknown is never suggested
      candidate("w", 1200, { category_handles: [] }),
      candidate("w", 1200, { category_handles: ["accessories", "edibles"] }), // also in a limited category
    ]) expect(chooseTip(base, PRICES, [bad], DEFAULT_CART_TIP)).toBeNull()
  })

  it("the allow-list holds only categories known to have no limit and staff cannot widen it", () => {
    expect([...TIP_CATEGORY_ALLOW_LIST].sort()).toEqual(["accessories", "apparel", "merch", "pants", "shirts", "sweatshirts"])
    const base = cartOf(9000)
    const widened = { ...DEFAULT_CART_TIP, excluded_category_handles: [] }
    expect(chooseTip(base, PRICES, [candidate("e", 1200, { category_handles: ["edibles"] })], widened)).toBeNull()
    expect(chooseTip(base, PRICES, [candidate("m", 1200, { category_handles: ["Merch"] })], widened)).not.toBeNull()
  })

  it("skips a candidate that shares an inventory item with any cart line, or whose stock is unknown", () => {
    const base = cartOf(9000)
    expect(chooseTip(base, PRICES, [candidate("s", 1200, { inventory_item_ids: ["inv_other", "inv_line"] })], DEFAULT_CART_TIP)).toBeNull()
    expect(chooseTip(base, PRICES, [candidate("s", 1200, { inventory_item_ids: [] })], DEFAULT_CART_TIP)).toBeNull()
    expect(chooseTip(base, PRICES, [candidate("s", 1200)], DEFAULT_CART_TIP)).not.toBeNull()
  })

  it("gives no tip to a customer in a group, nor for a size whose price depends on more than the region", () => {
    expect(chooseTip(cartOf(9000, { customer_group_count: 1 }), PRICES, [candidate("g", 1200)], DEFAULT_CART_TIP)).toBeNull()
    expect(chooseTip(cartOf(9000), PRICES, [candidate("g", 1200, { priced_for_everyone: false })], DEFAULT_CART_TIP)).toBeNull()
  })

  it("prefers the same category, whatever the margin, and is deterministic", () => {
    const base = cartOf(9000)
    const other = candidate("a-other", 1000, { category_ids: ["cat_other"], category_handles: ["accessories"] })
    const same = candidate("z-same", 2400)
    expect(chooseTip(base, PRICES, [other, same], DEFAULT_CART_TIP)?.variant_id).toBe("z-same")
    expect(chooseTip(base, PRICES, [same, other], DEFAULT_CART_TIP)?.variant_id).toBe("z-same")
    // within the same relevance the smaller change in the total wins, then the smaller price
    const cheap = candidate("b", 1000)
    expect(chooseTip(base, PRICES, [same, cheap], DEFAULT_CART_TIP)?.variant_id).toBe("b")
  })

  it("keys lines so a stale quote can be recognised", () => {
    expect(linesKey({ b: 2, a: 1, c: 0 })).toBe("a:1|b:2")
    expect(chooseTip(cartOf(9000), PRICES, [candidate("c1", 1200)], DEFAULT_CART_TIP)?.lines_key).toBe("var_a:1")
  })
})

describe("cartTipSettings", () => {
  it("accepts the default and refuses odd input", () => {
    expect(cartTipSettings.safeParse(DEFAULT_CART_TIP).success).toBe(true)
    expect(cartTipSettings.safeParse({ ...DEFAULT_CART_TIP, max_price_cents: 50 }).success).toBe(false)
    expect(cartTipSettings.safeParse({ ...DEFAULT_CART_TIP, excluded_product_handles: ["bad handle"] }).success).toBe(false)
    expect(cartTipSettings.safeParse({ ...DEFAULT_CART_TIP, extra: 1 }).success).toBe(false)
  })
})

it("says what the item is, once, and copes with a missing subtitle or size", () => {
  expect(tipLabel("Starter kit battery · 1 unit", "1 unit")).toBe("Starter kit battery · 1 unit")
  expect(tipLabel("Glass tip", "3 pack")).toBe("Glass tip · 3 pack")
  expect(tipLabel(null, "1 unit")).toBe("1 unit")
  expect(tipLabel(" ", null)).toBeNull()
})
