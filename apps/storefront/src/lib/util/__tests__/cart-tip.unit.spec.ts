import { cartLinesKey, tipIsCurrent, tipMoney, tipSentence, type CartTip } from "../cart-tip"

const tip = (over: Partial<CartTip> = {}): CartTip => ({
  variant_id: "v9", product_id: "p9", title: "Mint tin", size_label: "1 unit", thumbnail: null, price_cents: 1200,
  shipping_from_cents: 1299, shipping_to_cents: 399, total_change_cents: 300, total_now_cents: 10299, cart_total_cents: 10299, total_after_cents: 10599,
  lines_key: "v1:1", ...over,
})
const cart = { total: 102.99, items: [{ variant_id: "v1", quantity: 1 }] }

describe("cart tip wording", () => {
  it("says what the money does", () => {
    expect(tipSentence(tip())).toEqual({ price: "Add for $12.", effect: "Your total goes up $3." })
    expect(tipSentence(tip({ price_cents: 1250, total_change_cents: 275 }))).toEqual({ price: "Add for $12.50.", effect: "Your total goes up $2.75." })
    expect(tipSentence(tip({ total_change_cents: -50 })).effect).toBe("Your total goes down $0.50.")
    expect(tipSentence(tip({ total_change_cents: 0 })).effect).toBe("Your total stays the same.")
    expect(tipMoney(1999)).toBe("$19.99")
  })
})

describe("a quote belongs to one cart", () => {
  it("keys lines like the backend, merging a variant on two lines", () => {
    expect(cartLinesKey({ items: [{ variant_id: "b", quantity: 2 }, { variant_id: "a", quantity: 1 }, { variant_id: "b", quantity: 1 }] })).toBe("a:1|b:3")
  })
  it("is current only for the same lines and the same total", () => {
    expect(tipIsCurrent(tip(), cart)).toBe(true)
    expect(tipIsCurrent(tip(), { ...cart, total: 105.99 })).toBe(false)
    expect(tipIsCurrent(tip(), { ...cart, items: [{ variant_id: "v1", quantity: 2 }] })).toBe(false)
    expect(tipIsCurrent(tip(), { items: cart.items })).toBe(false)
    expect(tipIsCurrent(null, cart)).toBe(false)
  })
  it("before a shipping method is chosen the quote is matched against the items-only total on screen", () => {
    const early = tip({ total_now_cents: 10299, cart_total_cents: 9000 })
    const items = [{ variant_id: "v1", quantity: 1 }]
    expect(tipIsCurrent(early, { total: 90, items })).toBe(true)
    // the cart with shipping (102.99) is not the cart this quote was priced against, and neither is another items total
    expect(tipIsCurrent(early, { total: 102.99, items })).toBe(false)
    expect(tipIsCurrent(early, { total: 95, items })).toBe(false)
  })
  it("rounds the displayed total to cents the way the backend counts", () => {
    expect(tipIsCurrent(tip({ total_now_cents: 9999, cart_total_cents: 9999 }), { total: 99.99, items: [{ variant_id: "v1", quantity: 1 }] })).toBe(true)
  })
})
