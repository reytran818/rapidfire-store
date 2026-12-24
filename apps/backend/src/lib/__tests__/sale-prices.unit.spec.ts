import {
  ExistingSalePrice,
  parseSalePrice,
  pickSalePriceList,
  planSalePrices,
  SALE_PRICE_LIST_MARKER,
  SALE_PRICE_LIST_TITLE,
  SaleVariantInput,
  syncSalePrices,
} from "../sale-prices"

const createLists = jest.fn()
const createPrices = jest.fn()
const updatePrices = jest.fn()
const removePrices = jest.fn()
const updateLists = jest.fn()
jest.mock("@medusajs/medusa/core-flows", () => ({
  createPriceListsWorkflow: () => ({ run: createLists }),
  createPriceListPricesWorkflow: () => ({ run: createPrices }),
  updatePriceListPricesWorkflow: () => ({ run: updatePrices }),
  removePriceListPricesWorkflow: () => ({ run: removePrices }),
  updatePriceListsWorkflow: () => ({ run: updateLists }),
}))

const v = (
  id: string,
  sale_price: unknown,
  regular_amount: number | null
): SaleVariantInput => ({ id, sale_price, regular_amount })

const px = (
  id: string,
  variant_id: string | null,
  amount: number,
  currency_code = "usd"
): ExistingSalePrice => ({ id, variant_id, amount, currency_code })

describe("parseSalePrice", () => {
  it("accepts positive numbers and numeric strings, rounded to cents", () => {
    expect(parseSalePrice(33)).toBe(33)
    expect(parseSalePrice(32.999)).toBe(33)
    expect(parseSalePrice("12.5")).toBe(12.5)
  })

  it("rejects everything that is not a positive amount", () => {
    for (const bad of [0, -5, NaN, Infinity, null, undefined, "", " ", "abc", {}, [], true, 0.001]) {
      expect(parseSalePrice(bad)).toBeNull()
    }
  })
})

describe("planSalePrices", () => {
  it("adds a price for every variant whose sale price is lower than the regular price", () => {
    const plan = planSalePrices(
      [v("a", 33, 38), v("b", 10, 20), v("c", null, 30)],
      []
    )
    expect(plan.create).toEqual([
      { variant_id: "a", amount: 33, currency_code: "usd" },
      { variant_id: "b", amount: 10, currency_code: "usd" },
    ])
    expect(plan.update).toEqual([])
    expect(plan.remove).toEqual([])
  })

  it("updates a price whose amount changed and keeps an equal one", () => {
    const plan = planSalePrices(
      [v("a", 30, 38), v("b", 10, 20)],
      [px("p1", "a", 33), px("p2", "b", 10)]
    )
    expect(plan.update).toEqual([
      { id: "p1", variant_id: "a", amount: 30, currency_code: "usd" },
    ])
    expect(plan.unchanged).toBe(1)
    expect(plan.create).toEqual([])
    expect(plan.remove).toEqual([])
  })

  it("removes prices for variants no longer on sale, gone, duplicated or in another currency", () => {
    const plan = planSalePrices(
      [v("a", null, 38), v("b", 10, 20), v("c", 5, 9), v("d", 7, 9)],
      [
        px("p1", "a", 33), // sale cleared
        px("p2", "b", 10),
        px("p3", "b", 10), // duplicate for b
        px("p4", null, 5), // variant deleted
        px("p5", "c", 5, "eur"), // wrong currency
      ]
    )
    expect(plan.remove.sort()).toEqual(["p1", "p3", "p4", "p5"])
    expect(plan.unchanged).toBe(1)
    // c lost its only (wrong currency) price, so it is re-added in USD.
    expect(plan.create.map((c) => c.variant_id).sort()).toEqual(["c", "d"])
  })

  it("ignores a sale price that is not lower than the regular price and counts it", () => {
    const plan = planSalePrices(
      [v("eq", 38, 38), v("hi", 45, 38), v("ok", 37.99, 38), v("none", 5, null)],
      []
    )
    expect(plan.create.map((c) => c.variant_id)).toEqual(["ok"])
    expect(plan.ignored_not_lower).toBe(2)
    expect(plan.ignored_no_regular_price).toBe(1)
    expect(plan.ignored_variant_ids.sort()).toEqual(["eq", "hi", "none"])
  })

  it("removes an existing price when the sale price becomes invalid for the regular price", () => {
    const plan = planSalePrices([v("a", 40, 38)], [px("p1", "a", 33)])
    expect(plan.remove).toEqual(["p1"])
    expect(plan.create).toEqual([])
    expect(plan.ignored_not_lower).toBe(1)
  })

  it("compares in cents, not floating point", () => {
    const plan = planSalePrices([v("a", 0.1 + 0.2, 0.3)], [])
    expect(plan.create).toEqual([])
    expect(plan.ignored_not_lower).toBe(1)
    const same = planSalePrices([v("a", 19.99, 25)], [px("p", "a", 19.990000000001)])
    expect(same.unchanged).toBe(1)
    expect(same.update).toEqual([])
  })

  it("is idempotent: applying the plan and planning again changes nothing", () => {
    const variants = [
      v("a", 33, 38),
      v("b", 10, 20),
      v("c", 50, 20),
      v("d", null, 9),
      v("e", 4, 9),
    ]
    let state: ExistingSalePrice[] = [
      px("p1", "a", 31),
      px("p2", "d", 5),
      px("p3", "e", 4),
      px("p4", "e", 4),
      px("p5", null, 1),
    ]
    const first = planSalePrices(variants, state)
    expect(first.create.length + first.update.length + first.remove.length).toBeGreaterThan(0)

    state = state.filter((s) => !first.remove.includes(s.id))
    state = state.map((s) => {
      const u = first.update.find((x) => x.id === s.id)
      return u ? { ...s, amount: u.amount } : s
    })
    first.create.forEach((c, i) =>
      state.push({ id: `new${i}`, variant_id: c.variant_id, amount: c.amount, currency_code: c.currency_code })
    )

    const second = planSalePrices(variants, state)
    expect(second.create).toEqual([])
    expect(second.update).toEqual([])
    expect(second.remove).toEqual([])
    expect(second.unchanged).toBe(3) // a, b, e
    expect(second.ignored_not_lower).toBe(first.ignored_not_lower)
  })
})

// A fake container with an in-memory price list so the whole sync runs.
function makeContainer(opts: {
  variants: any[]
  lists?: any[]
  prices?: any[]
  orders?: boolean
}) {
  const lists = opts.lists ?? []
  const prices = opts.prices ?? []
  const pricing = {
    listPriceLists: jest.fn(async () => lists),
    listPrices: jest.fn(async () => prices),
  }
  const query = {
    graph: jest.fn(async (arg: any) =>
      arg?.entity === "order"
        ? { data: opts.orders ? [{ id: "order_1" }] : [] }
        : { data: opts.variants }
    ),
  }
  return {
    pricing,
    container: {
      resolve: (key: string) => (key === "pricing" ? pricing : query),
    } as any,
  }
}

const variantRow = (id: string, sale: unknown, regular: number | null) => ({
  id,
  metadata: { sale_price: sale },
  price_set: {
    id: `ps_${id}`,
    prices:
      regular === null
        ? []
        : [
            { amount: regular, currency_code: "usd", price_list_id: null, rules_count: 0, min_quantity: null, max_quantity: null },
            // Prices that must never count as the regular price:
            { amount: 1, currency_code: "usd", price_list_id: "plist_other", rules_count: 0 },
            { amount: 2, currency_code: "usd", price_list_id: null, rules_count: 1 },
            { amount: 3, currency_code: "eur", price_list_id: null, rules_count: 0 },
          ],
  },
})

describe("planSalePrices staff-added prices", () => {
  it("never removes a price on a variant the import does not own", () => {
    const plan = planSalePrices(
      [v("a", 30, 38), v("staff", null, 20)],
      [px("p_a", "a", 30), px("p_staff", "staff", 15)],
      new Set(["a"])
    )
    expect(plan.remove).toEqual([])
    expect(plan.unchanged).toBe(1)
    expect(plan.kept_staff).toBe(1)
    expect(plan.managed_variant_ids).toEqual(["a"])
  })

  it("removes a price on a variant the import created earlier that is no longer on sale", () => {
    const plan = planSalePrices([v("c", null, 9)], [px("p_c", "c", 5)], new Set(["c"]))
    expect(plan.remove).toEqual(["p_c"])
    expect(plan.kept_staff).toBe(0)
  })

  it("a price whose variant no longer exists is still removed", () => {
    const plan = planSalePrices([v("a", 30, 38)], [px("gone", null, 5)], new Set())
    expect(plan.remove).toEqual(["gone"])
  })
})

describe("syncSalePrices", () => {
  it("keeps a sale price staff added (variant without sale_price metadata, not tracked as import-owned)", async () => {
    const { container } = makeContainer({
      variants: [variantRow("a", 30, 38), variantRow("s", null, 20)],
      lists: [{ id: "plist_1", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "active", rules_count: 0, metadata: { system: SALE_PRICE_LIST_MARKER } }],
      prices: [
        { id: "pr_a", amount: 30, currency_code: "usd", price_set_id: "ps_a" },
        { id: "pr_s", amount: 15, currency_code: "usd", price_set_id: "ps_s" },
      ],
      orders: true, // with orders, an unrecorded list cannot be seeded
    })
    const r = await syncSalePrices(container)
    expect(removePrices).not.toHaveBeenCalled()
    expect(r).toMatchObject({ removed: 0, unchanged: 1 })
    // Ownership is recorded for what the import manages, never for the staff price.
    expect(updateLists).toHaveBeenCalledWith({
      input: { price_lists_data: [{ id: "plist_1", metadata: { system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a"] } }] },
    })
  })

  const unmarked = { id: "plist_1", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "active", rules_count: 0, metadata: { system: SALE_PRICE_LIST_MARKER } }
  const stale = [
    { id: "pr_a", amount: 30, currency_code: "usd", price_set_id: "ps_a" },
    { id: "pr_old", amount: 15, currency_code: "usd", price_set_id: "ps_old" },
  ]

  it("first run with no ownership record and no orders: seeds ownership from rows whose variant has a sale_price, so an ended or invalid sale is removed", async () => {
    const { container } = makeContainer({
      variants: [variantRow("a", 30, 38), variantRow("old", 25, 20)], // old: sale_price not below regular
      lists: [unmarked],
      prices: stale,
    })
    const r = await syncSalePrices(container)
    expect(removePrices).toHaveBeenCalledWith({ input: { ids: ["pr_old"] } })
    expect(r.removed).toBe(1)
    expect(r.warnings.join(" ")).not.toMatch(/staff|kept/)
    expect(updateLists).toHaveBeenCalledWith({
      input: { price_lists_data: [{ id: "plist_1", metadata: { system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a"] } }] },
    })
  })

  it("seeding with no orders keeps a row whose variant has no sale_price and warns with count and ids, also in the dry run", async () => {
    for (const dryRun of [false, true]) {
      removePrices.mockClear()
      const { container } = makeContainer({
        variants: [variantRow("a", 30, 38), variantRow("staff", null, 20)],
        lists: [unmarked],
        prices: [stale[0], { id: "pr_s", amount: 15, currency_code: "usd", price_set_id: "ps_staff" }],
      })
      const r = await syncSalePrices(container, { dryRun })
      expect(removePrices).not.toHaveBeenCalled()
      expect(r.removed).toBe(0)
      expect(r.warnings.join(" ")).toMatch(/1 existing sale price\(s\).*not marked import-owned.*Variant ids: staff/)
    }
  })

  it("first run with no ownership record but orders exist: keeps every stale row and warns clearly", async () => {
    const { container } = makeContainer({
      variants: [variantRow("a", 30, 38), variantRow("old", null, 20)],
      lists: [unmarked],
      prices: stale,
      orders: true,
    })
    const r = await syncSalePrices(container)
    expect(removePrices).not.toHaveBeenCalled()
    expect(r.removed).toBe(0)
    expect(r.warnings.join(" ")).toMatch(/1 sale price\(s\).*store has orders.*cannot be told apart/)
    // The record is still written for the managed variants, and the kept
    // rows are named by variant id so the one-time cleanup is mechanical.
    expect(updateLists).toHaveBeenCalledWith({
      input: { price_lists_data: [{ id: "plist_1", metadata: { system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a"] } }] },
    })
    expect(r.warnings.join(" ")).toMatch(/Variant ids of the kept rows: old\)/)
  })

  it("an existing ownership record is never reseeded, whatever the orders", async () => {
    const { container } = makeContainer({
      variants: [variantRow("a", 30, 38), variantRow("staff", null, 20)],
      lists: [{ ...unmarked, metadata: { system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a"] } }],
      prices: [stale[0], { id: "pr_s", amount: 15, currency_code: "usd", price_set_id: "ps_staff" }],
    })
    await syncSalePrices(container)
    expect(removePrices).not.toHaveBeenCalled()
  })

  it("records the variants it created on a new list", async () => {
    const { container } = makeContainer({ variants: [variantRow("a", 33, 38)] })
    await syncSalePrices(container)
    const list = createLists.mock.calls[0][0].input.price_lists_data[0]
    expect(list.metadata).toEqual({ system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a"] })
  })

  it("does not rewrite the ownership record when it is unchanged, nor on a dry run", async () => {
    const list = { id: "plist_1", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "active", rules_count: 0, metadata: { system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a"] } }
    const prices = [{ id: "pr_a", amount: 30, currency_code: "usd", price_set_id: "ps_a" }]
    await syncSalePrices(makeContainer({ variants: [variantRow("a", 30, 38)], lists: [list], prices }).container)
    expect(updateLists).not.toHaveBeenCalled()
    await syncSalePrices(makeContainer({ variants: [variantRow("a", 30, 38), variantRow("b", 5, 9)], lists: [list], prices }).container, { dryRun: true })
    expect(updateLists).not.toHaveBeenCalled()
  })

  it("writes the union of the old record and the desired ids BEFORE any price write, then the final set (crash in the middle)", async () => {
    const list = { id: "plist_1", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "active", rules_count: 0, metadata: { system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a", "old"] } }
    const prices = [
      { id: "pr_a", amount: 30, currency_code: "usd", price_set_id: "ps_a" },
      { id: "pr_old", amount: 15, currency_code: "usd", price_set_id: "ps_old" },
    ]
    const order: string[] = []
    updateLists.mockImplementation(async () => { order.push("record") })
    removePrices.mockImplementation(async () => { order.push("remove") })
    createPrices.mockImplementation(async () => { throw new Error("process died") })
    const variants = [variantRow("a", 30, 38), variantRow("old", null, 20), variantRow("b", 5, 9)]
    await expect(syncSalePrices(makeContainer({ variants, lists: [list], prices }).container)).rejects.toThrow("process died")
    // The record was widened first and nothing narrowed it after the crash.
    expect(order).toEqual(["record", "remove"])
    expect(updateLists).toHaveBeenCalledTimes(1)
    expect(updateLists.mock.calls[0][0].input.price_lists_data[0].metadata.import_variant_ids).toEqual(["a", "b", "old"])
  })

  it("on success the second write narrows the record to the final set", async () => {
    const list = { id: "plist_1", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "active", rules_count: 0, metadata: { system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a", "old"] } }
    const prices = [
      { id: "pr_a", amount: 30, currency_code: "usd", price_set_id: "ps_a" },
      { id: "pr_old", amount: 15, currency_code: "usd", price_set_id: "ps_old" },
    ]
    const variants = [variantRow("a", 30, 38), variantRow("old", null, 20), variantRow("b", 5, 9)]
    await syncSalePrices(makeContainer({ variants, lists: [list], prices }).container)
    const written = updateLists.mock.calls.map((c) => c[0].input.price_lists_data[0].metadata.import_variant_ids)
    expect(written).toEqual([["a", "b", "old"], ["a", "b"]])
  })

  beforeEach(() => {
    for (const m of [createLists, createPrices, updatePrices, removePrices, updateLists]) m.mockReset()
    createLists.mockResolvedValue({ result: [{ id: "plist_new" }] })
  })

  it("creates the sale price list and its prices when none exists", async () => {
    const { container } = makeContainer({
      variants: [variantRow("a", 33, 38), variantRow("b", 40, 38), variantRow("c", null, 10)],
    })
    const r = await syncSalePrices(container)

    expect(createLists).toHaveBeenCalledTimes(1)
    const list = createLists.mock.calls[0][0].input.price_lists_data[0]
    expect(list).toMatchObject({
      title: SALE_PRICE_LIST_TITLE,
      type: "sale",
      status: "active",
      metadata: { system: SALE_PRICE_LIST_MARKER },
    })
    expect(list.rules).toBeUndefined()
    expect(createPrices).toHaveBeenCalledWith({
      input: {
        data: [
          { id: "plist_new", prices: [{ variant_id: "a", amount: 33, currency_code: "usd" }] },
        ],
      },
    })
    expect(updatePrices).not.toHaveBeenCalled()
    expect(removePrices).not.toHaveBeenCalled()
    expect(r).toMatchObject({ price_list_created: true, on_sale: 1, created: 1, ignored: 1, ignored_not_lower: 1 })
  })

  it("adds, updates and removes against an existing list", async () => {
    const { container } = makeContainer({
      variants: [
        variantRow("a", 30, 38), // update 33 -> 30
        variantRow("b", 10, 20), // unchanged
        variantRow("c", null, 9), // remove
        variantRow("d", 5, 9), // add
      ],
      lists: [{ id: "plist_1", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "active", rules_count: 0, metadata: { system: SALE_PRICE_LIST_MARKER, import_variant_ids: ["a", "b", "c"] } }],
      prices: [
        { id: "pr_a", amount: 33, currency_code: "usd", price_set_id: "ps_a" },
        { id: "pr_b", amount: 10, currency_code: "usd", price_set_id: "ps_b" },
        { id: "pr_c", amount: 5, currency_code: "usd", price_set_id: "ps_c" },
      ],
    })
    const r = await syncSalePrices(container)

    expect(createLists).not.toHaveBeenCalled()
    expect(removePrices).toHaveBeenCalledWith({ input: { ids: ["pr_c"] } })
    expect(updatePrices).toHaveBeenCalledWith({
      input: { data: [{ id: "plist_1", prices: [{ id: "pr_a", variant_id: "a", amount: 30, currency_code: "usd" }] }] },
    })
    expect(createPrices).toHaveBeenCalledWith({
      input: { data: [{ id: "plist_1", prices: [{ variant_id: "d", amount: 5, currency_code: "usd" }] }] },
    })
    expect(r).toMatchObject({ created: 1, updated: 1, removed: 1, unchanged: 1, on_sale: 3 })
  })

  it("is idempotent: a list that already matches triggers no workflow", async () => {
    const { container } = makeContainer({
      variants: [variantRow("a", 33, 38), variantRow("b", 99, 20)],
      lists: [{ id: "plist_1", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "active", rules_count: 0, metadata: { system: SALE_PRICE_LIST_MARKER } }],
      prices: [{ id: "pr_a", amount: 33, currency_code: "usd", price_set_id: "ps_a" }],
    })
    const r = await syncSalePrices(container)
    for (const m of [createLists, createPrices, updatePrices, removePrices]) {
      expect(m).not.toHaveBeenCalled()
    }
    expect(r).toMatchObject({ created: 0, updated: 0, removed: 0, unchanged: 1, ignored: 1, price_list_created: false })
  })

  it("creates nothing when no variant is on sale", async () => {
    const { container } = makeContainer({ variants: [variantRow("a", 50, 38)] })
    const r = await syncSalePrices(container)
    expect(createLists).not.toHaveBeenCalled()
    expect(r.price_list_id).toBeNull()
    expect(r.ignored).toBe(1)
  })

  it("writes nothing on a dry run and reports a list that is not active", async () => {
    const { container } = makeContainer({
      variants: [variantRow("a", 33, 38)],
      lists: [{ id: "plist_1", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "draft", rules_count: 0, metadata: { system: SALE_PRICE_LIST_MARKER } }],
      prices: [],
    })
    const r = await syncSalePrices(container, { dryRun: true })
    for (const m of [createLists, createPrices, updatePrices, removePrices]) {
      expect(m).not.toHaveBeenCalled()
    }
    expect(r.created).toBe(1)
    expect(r.warnings.join(" ")).toMatch(/draft/)
  })

  const marked = (id: string, created_at: string) => ({
    id,
    title: SALE_PRICE_LIST_TITLE,
    type: "sale",
    status: "active",
    rules_count: 0,
    created_at,
    metadata: { system: SALE_PRICE_LIST_MARKER },
  })

  it("never adopts a list by its title: an unmarked list is left alone and a marked one is created", async () => {
    const { container, pricing } = makeContainer({
      variants: [variantRow("a", 33, 38)],
      lists: [{ id: "plist_staff", title: SALE_PRICE_LIST_TITLE, type: "sale", status: "active", rules_count: 0, metadata: null }],
    })
    const r = await syncSalePrices(container)
    expect(createLists).toHaveBeenCalledTimes(1)
    expect(createPrices).toHaveBeenCalledWith({
      input: { data: [{ id: "plist_new", prices: [{ variant_id: "a", amount: 33, currency_code: "usd" }] }] },
    })
    expect(pricing.listPrices).not.toHaveBeenCalled() // the staff list's prices are never read, let alone removed
    expect(removePrices).not.toHaveBeenCalled()
    expect(r.warnings.join(" ")).toMatch(/plist_staff.*no "rapidfire-sale" marker|no "rapidfire-sale" marker/)
  })

  it("with two marked lists it uses the oldest, warns, and never touches the other", async () => {
    // Listed newest first on purpose: the choice must not depend on order.
    const lists = [marked("plist_b", "2026-10-12T00:00:00Z"), marked("plist_a", "2026-10-11T00:00:00Z")]
    const { container, pricing } = makeContainer({
      variants: [variantRow("a", 30, 38), variantRow("d", 5, 9)],
      lists,
      prices: [{ id: "pr_a", amount: 33, currency_code: "usd", price_set_id: "ps_a" }],
    })
    const r = await syncSalePrices(container)
    expect(r.price_list_id).toBe("plist_a")
    expect(pricing.listPrices).toHaveBeenCalledWith({ price_list_id: ["plist_a"] }, expect.anything())
    expect(updatePrices).toHaveBeenCalledWith({
      input: { data: [{ id: "plist_a", prices: [{ id: "pr_a", variant_id: "a", amount: 30, currency_code: "usd" }] }] },
    })
    expect(createPrices).toHaveBeenCalledWith({
      input: { data: [{ id: "plist_a", prices: [{ variant_id: "d", amount: 5, currency_code: "usd" }] }] },
    })
    const touched = JSON.stringify([updatePrices.mock.calls, createPrices.mock.calls, removePrices.mock.calls, createLists.mock.calls])
    expect(touched).not.toContain("plist_b")
    expect(r.warnings.join(" ")).toMatch(/2 price lists carry.*oldest \(plist_a\).*plist_b untouched/)
  })

  it("picks the same list whatever the order, breaking ties by id", () => {
    const a = marked("plist_a", "2026-10-11T00:00:00Z")
    const b = marked("plist_b", "2026-10-11T00:00:00Z")
    expect(pickSalePriceList([b, a]).list?.id).toBe("plist_a")
    expect(pickSalePriceList([a, b]).list?.id).toBe("plist_a")
    expect(pickSalePriceList([]).list).toBeNull()
  })
})
