import { PUBLIC_PRICE_RULE_ATTRIBUTES, withoutPersonalPriceRules } from "../price-rule-redaction"

const rows = () => [
  { id: "prule_1", attribute: "customer_id", value: "cus_private" },
  { id: "prule_2", attribute: "customer.email", value: "buyer@example.com" },
  { id: "prule_3", attribute: "customer.groups.id", value: "cusgroup_1" },
  { id: "prule_4", attribute: "region_id", value: "reg_1" },
  { id: "prule_5", attribute: "item_total", operator: "gte", value: "99" },
  { id: "prule_6", value: "cus_value_only" },
  { id: "prule_7", attribute: "Region_ID", value: "cus_case" },
]

describe("withoutPersonalPriceRules", () => {
  it("allows only the reviewed attributes", () => {
    expect([...PUBLIC_PRICE_RULE_ATTRIBUTES].sort()).toEqual(["enabled_in_store", "is_return", "item_total", "region_id"])
  })

  it("omits raw prices and price lists with a non-public rule row, at any depth, keeping public ones whole", () => {
    const body = { products: [{ variants: [{ price_set: { prices: [
      { id: "price_personal", amount: 20, price_rules: rows() },
      { id: "price_public", amount: 30, price_rules: [{ id: "prule_4", attribute: "region_id", value: "reg_1" }],
        price_list: { id: "plist_1", price_list_rules: rows() } },
      { id: "price_plain", amount: 31, price_rules: [] },
    ] } }] }] }
    const out = withoutPersonalPriceRules(body) as typeof body
    const prices = out.products[0].variants[0].price_set.prices as Array<Record<string, any>>
    expect(prices.map((p) => p.id)).toEqual(["price_public", "price_plain"])
    expect(prices[0].price_rules).toEqual([{ id: "prule_4", attribute: "region_id", value: "reg_1" }])
    // A conditioned price list held by a key is dropped too.
    expect(prices[0].price_list).toBeUndefined()
    expect(JSON.stringify(out)).not.toMatch(/cus_|buyer@|cusgroup/)
    // never mutates its input
    expect(body.products[0].variants[0].price_set.prices).toHaveLength(3)
  })

  it("omits transformed prices and price lists whose rules record names a customer; region-only prices stay", () => {
    const out = withoutPersonalPriceRules({
      product: { variants: [{ prices: [
        { id: "p_regular", amount: 30, currency_code: "usd", rules: {} },
        { id: "p_region", amount: 28, currency_code: "usd", rules: { region_id: "reg_1" } },
        { id: "p_personal", amount: 20, currency_code: "usd", rules: { customer_id: "cus_private" } },
        { id: "p_mixed", amount: 25, currency_code: "usd", rules: { region_id: "reg_1", "customer.email": "buyer@example.com" } },
      ] }] },
      price_lists: [
        { id: "plist_group", title: "Group", starts_at: null, rules: { "customer.groups.id": ["cusgroup_1"] }, prices: [] },
        { id: "plist_sale", title: "Sale", starts_at: null, rules: {}, prices: [{ id: "pl_p", amount: 9, currency_code: "usd", rules: {} }] },
      ],
      price_list: { id: "plist_detail", starts_at: null, rules: { "customer.groups.id": ["cusgroup_1"] } },
    }) as Record<string, any>
    expect(out.product.variants[0].prices.map((p: { id: string }) => p.id)).toEqual(["p_regular", "p_region"])
    expect(out.price_lists.map((p: { id: string }) => p.id)).toEqual(["plist_sale"])
    expect(out.price_list).toBeUndefined()
    expect(JSON.stringify(out)).not.toMatch(/cus_|buyer@|cusgroup/)
  })

  it("omits a price whose rules_count exceeds the public rules visible on it (conditions not returned)", () => {
    const out = withoutPersonalPriceRules({ prices: [
      { id: "a", amount: 1, rules_count: 0 },
      { id: "b", amount: 2, rules_count: 1 },
      { id: "c", amount: 3, rules_count: 1, price_rules: [{ attribute: "region_id", value: "reg_1" }] },
      { id: "d", amount: 4, rules_count: 2, price_rules: [{ attribute: "region_id", value: "reg_1" }] },
      { id: "e", amount: 5, rules_count: 1, rules: { region_id: "reg_1" } },
    ] }) as { prices: Array<{ id: string }> }
    expect(out.prices.map((p) => p.id)).toEqual(["a", "c", "e"])
  })

  it("the installed dashboard variant screen and pricing editor pick only the ordinary price after shaping", () => {
    // Mirrors node_modules/@medusajs/dashboard/src/routes/product-variants/product-variant-detail/components/
    // variant-prices-section/variant-prices-section.tsx:23 (`.filter((p) => !Object.keys(p.rules || {}).length)`).
    const variantScreen = (prices: Array<{ amount: number; rules?: Record<string, unknown> }>) =>
      prices.filter((p) => !Object.keys(p.rules || {}).length).map((p) => p.amount)
    // Mirrors node_modules/@medusajs/dashboard/src/routes/products/product-prices/pricing-edit.tsx:62-68 (prices keyed
    // by region when a region rule exists, else by currency; a later price overwrites an earlier one).
    const pricingEditor = (prices: Array<{ amount: number; currency_code: string; rules?: Record<string, string> }>) =>
      prices.reduce((acc: Record<string, number>, p) => {
        if (p.rules?.region_id) acc[p.rules.region_id] = p.amount
        else acc[p.currency_code] = p.amount
        return acc
      }, {})
    type Price = { id: string; amount: number; currency_code: string; rules: Record<string, string> }
    const body: { variant: { prices: Price[] } } = { variant: { prices: [
      { id: "regular", amount: 30, currency_code: "usd", rules: {} },
      { id: "customer", amount: 20, currency_code: "usd", rules: { customer_id: "cus_private" } },
      { id: "region_customer", amount: 18, currency_code: "usd", rules: { region_id: "reg_1", customer_id: "cus_private" } },
      { id: "region", amount: 28, currency_code: "usd", rules: { region_id: "reg_1" } },
    ] } }
    const shaped = (withoutPersonalPriceRules(body) as typeof body).variant.prices
    expect(variantScreen(shaped)).toEqual([30])
    expect(pricingEditor(shaped)).toEqual({ usd: 30, reg_1: 28 })
    // The round 2 behaviour (emptying the rules) made the screen show both 30 and 20, and the editor take 20 and 18.
    const emptied = body.variant.prices.map((p) => ({ ...p, rules: Object.fromEntries(Object.entries(p.rules).filter(([k]) => k === "region_id")) }))
    expect(variantScreen(emptied)).toEqual([30, 20])
    expect(pricingEditor(emptied)).toEqual({ usd: 20, reg_1: 28 })
  })

  it("filters rule arrays but keeps tax rate rules", () => {
    const out = withoutPersonalPriceRules({
      shipping_option: { amount: 5, prices: [], rules: [{ attribute: "enabled_in_store", value: "true" }, { attribute: "customer_id", value: "cus_x" }] },
      promotion: { rules: [{ attribute: "customer.groups.id", operator: "in", values: [{ value: "cusgroup_1" }] }, { attribute: "currency_code", values: ["usd"] }] },
      tax_rate: { rules: [{ reference: "product", reference_id: "prod_1" }, { reference: "customer", reference_id: "cus_y" }, "x"] },
    }) as Record<string, any>
    // The shipping option itself stays (offered and charged as before); only its rule rows are shaped.
    expect(out.shipping_option).toEqual({ amount: 5, prices: [], rules: [{ attribute: "enabled_in_store", value: "true" }] })
    expect(out.promotion.rules).toEqual([])
    expect(out.tax_rate.rules).toEqual([{ reference: "product", reference_id: "prod_1" }, "x"])
  })

  it("leaves rules that are not pricing rules alone", () => {
    const delivery = { rules: [{ id: "dcr_1", area: null, option_id: "so_1", cost_cents: 500 }] }
    expect(withoutPersonalPriceRules(delivery)).toEqual(delivery)
    const shippingAccount = { rules: { min_reason: 8, default_rule: "Same account as before" } }
    expect(withoutPersonalPriceRules(shippingAccount)).toEqual(shippingAccount)
    // The store deals-fees rules (numbers, nulls, objects) are never touched.
    const deals = { rules: { crypto_discount_percent: 5, cashapp_fee_percent: null, first_order_free_shipping: { min_subtotal_cents: 4900 } } }
    expect(withoutPersonalPriceRules(deals)).toEqual(deals)
  })

  it("leaves unrelated values and serialisable objects intact", () => {
    const when = new Date("2026-12-01T00:00:00.000Z")
    const out = withoutPersonalPriceRules({ a: [1, "b", null], when, nested: { toJSON: () => ({ price_rules: rows() }) } }) as Record<string, any>
    expect(out.a).toEqual([1, "b", null])
    expect(out.when).toBe(when)
    expect(out.nested).toBeUndefined()
  })
})

// Access audit 8, round 4 (review r3 finding 2): the shaping ran on every /store response and emptied any key named
// `rules` and dropped any object with a positive `rules_count`, including opaque buyer and provider data. It now judges
// only the real pricing and shipping relation paths and never descends into opaque data.
describe("withoutPersonalPriceRules leaves opaque data alone (round 4)", () => {
  const keep = (body: unknown) => expect(withoutPersonalPriceRules(body)).toEqual(body)

  it("cart metadata holding a `rules` record is unchanged", () => {
    keep({ cart: { metadata: { rules: { delivery_note: "Keep upright" } } } })
  })

  it("metadata with a positive rules_count is unchanged", () => {
    keep({ metadata: { rules_count: 1, note: "Keep upright" } })
    keep({ cart: { id: "cart_1", metadata: { rules_count: 2, rules: ["a"], prices: [{ amount: 1, rules_count: 3 }] } } })
  })

  it("line item metadata, shipping method data, order metadata and payment session data are unchanged", () => {
    keep({ cart: { items: [{ id: "item_1", metadata: { rules: { gift: "yes" }, rules_count: 1, price_rules: [{ attribute: "customer_id", value: "x" }] } }] } })
    keep({ cart: { shipping_methods: [{ id: "sm_1", amount: 5, data: { rules: [{ attribute: "door", value: "back" }], rules_count: 4 } }] } })
    keep({ order: { id: "order_1", metadata: { rules: { note: "Ring twice" }, rules_count: 1 }, items: [{ metadata: { rules_count: 1 } }] } })
    keep({ cart: { payment_collection: { payment_sessions: [{ id: "ps_1", data: { rules: { k: "v" }, rules_count: 1, prices: [{ rules_count: 9 }] } }] } } })
    keep({ payment_collection: { payments: [{ id: "pay_1", data: { rules: ["x"] }, provider_data: { rules_count: 1 } }] } })
  })

  it("app and user metadata, and provider data anywhere, are unchanged", () => {
    keep({ customer: { metadata: { rules: { a: "b" } } }, x: { provider_data: { rules: [{ attribute: "customer_id", value: "c" }] } } })
  })

  it("an object that is not a price, price list, shipping option, promotion or tax rate keeps its rules and rules_count", () => {
    keep({ widget: { rules: [{ attribute: "customer_id", value: "kept" }], rules_count: 3 } })
    keep({ items: [{ id: "x", rules_count: 1, rules: { anything: "kept" } }] })
  })

  it("still shapes the real relation paths", () => {
    const out = withoutPersonalPriceRules({
      cart: { metadata: { rules: { delivery_note: "Keep upright" } } },
      shipping_options: [{ id: "so_1", rules: [{ attribute: "customer_id", value: "cus_x" }, { attribute: "enabled_in_store", value: "true" }],
        prices: [{ id: "sp_personal", amount: 1, rules_count: 1, price_rules: [{ attribute: "customer_id", value: "cus_x" }] }, { id: "sp_tier", amount: 2, rules_count: 1, price_rules: [{ attribute: "item_total", operator: "gte", value: "99" }] }],
        metadata: { rules_count: 1 } }],
      products: [{ id: "p", metadata: { rules: { a: "b" } }, variants: [{ prices: [{ id: "hidden", amount: 1, rules_count: 1 }, { id: "plain", amount: 2, rules_count: 0 }] }] }],
    }) as Record<string, any>
    expect(out.cart.metadata).toEqual({ rules: { delivery_note: "Keep upright" } })
    expect(out.shipping_options[0].rules).toEqual([{ attribute: "enabled_in_store", value: "true" }])
    expect(out.shipping_options[0].prices.map((p: { id: string }) => p.id)).toEqual(["sp_tier"])
    expect(out.shipping_options[0].metadata).toEqual({ rules_count: 1 })
    expect(out.products[0].metadata).toEqual({ rules: { a: "b" } })
    expect(out.products[0].variants[0].prices.map((p: { id: string }) => p.id)).toEqual(["plain"])
  })
})

// Access audit 8, round 5 (review r4 finding): the remaining entities whose JSON `data` column reaches a store
// response (swept from the installed models: shipping options, line item and shipping method tax lines, fulfillments,
// account holders) hold provider data, never pricing module rows, so nested pricing-like keys pass byte for byte.
describe("withoutPersonalPriceRules leaves every provider `data` column alone (round 5)", () => {
  const keep = (body: unknown) => expect(withoutPersonalPriceRules(body)).toEqual(body)
  const opaque = () => ({ prices: [{ rules_count: 1, note: "Keep upright" }], price: { rules: { customer_id: "kept" }, amount: 1 },
    rules: [{ attribute: "customer_id", value: "kept" }], price_rules: [{ attribute: "customer_id", value: "kept" }],
    price_list: { rules_count: 2 }, promotions: [{ rules: [{ attribute: "x", value: "kept" }] }] })

  it("shipping option data, singular and plural", () => {
    keep({ shipping_options: [{ id: "so_1", rules: [], prices: [], data: opaque() }] })
    keep({ shipping_option: { id: "so_1", rules: [], prices: [], data: opaque() } })
  })

  it("line item and shipping method tax line data, singular and plural, on carts and orders", () => {
    keep({ cart: { items: [{ id: "i", tax_lines: [{ id: "tl", rate: 0, data: opaque() }] }], shipping_methods: [{ id: "sm", tax_lines: [{ id: "stl", data: opaque() }] }] } })
    keep({ order: { items: [{ id: "i", tax_lines: [{ id: "tl", data: opaque() }] }], shipping_methods: [{ id: "sm", tax_lines: [{ id: "stl", data: opaque() }] }] } })
    keep({ tax_line: { id: "tl", data: opaque() } })
  })

  it("fulfillment and account holder data, singular and plural", () => {
    keep({ order: { fulfillments: [{ id: "ful_1", data: opaque() }] } })
    keep({ fulfillment: { id: "ful_1", data: opaque() } })
    keep({ customer: { account_holders: [{ id: "acchld_1", data: opaque() }] } })
    keep({ account_holder: { id: "acchld_1", data: opaque() } })
  })

  it("real pricing relations beside that data are still shaped", () => {
    const out = withoutPersonalPriceRules({
      shipping_options: [{ id: "so_1", data: opaque(),
        rules: [{ attribute: "customer_id", value: "cus_x" }, { attribute: "is_return", value: "false" }],
        prices: [{ id: "sp_personal", amount: 1, rules_count: 1, price_rules: [{ attribute: "customer_id", value: "cus_x" }] }, { id: "sp_plain", amount: 2, rules_count: 0, price_rules: [] }] }],
      cart: { items: [{ id: "i", tax_lines: [{ id: "tl", data: opaque() }], variant: { prices: [{ id: "hidden", amount: 1, rules_count: 1 }, { id: "plain", amount: 2, rules_count: 0 }] } }] },
      // A `data` key on anything that is not a provider-data owner is still walked.
      widget: { data: { prices: [{ id: "hidden", amount: 1, rules_count: 1 }, { id: "plain", amount: 2, rules_count: 0 }] } },
    }) as Record<string, any>
    expect(out.shipping_options[0].data).toEqual(opaque())
    expect(out.shipping_options[0].rules).toEqual([{ attribute: "is_return", value: "false" }])
    expect(out.shipping_options[0].prices.map((p: { id: string }) => p.id)).toEqual(["sp_plain"])
    expect(out.cart.items[0].tax_lines[0].data).toEqual(opaque())
    expect(out.cart.items[0].variant.prices.map((p: { id: string }) => p.id)).toEqual(["plain"])
    expect(out.widget.data.prices.map((p: { id: string }) => p.id)).toEqual(["plain"])
  })
})
