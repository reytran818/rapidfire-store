jest.mock("../../catalog-summary/availability", () => ({
  getWholeLineAvailability: jest.fn(),
}))
jest.mock("@medusajs/medusa/core-flows", () => ({
  addToCartWorkflow: jest.fn(),
  createCartWorkflow: jest.fn(),
}))
import { getWholeLineAvailability } from "../../catalog-summary/availability"
import { addToCartWorkflow, createCartWorkflow } from "@medusajs/medusa/core-flows"
import { overlayProduct } from "../cards"
import { aggregateHistory, buildBuyAgainCards, summarizeRecentOrders } from "../buy-again"
import { loadLiveVariants } from "../live"
import { planReorder, reorderIntoCart } from "../reorder"
import { alsoBought, buyAgain, forYou, recentlyViewed } from "../service"
import { primeSnapshotMemory, resetSnapshotMemory } from "../snapshot-store"
import { NOW, order, row, snapshotOf } from "./fixtures"

function harness(outOfStock: string[] = [], many = false) {
  const rows = [row("SRC"), row("AAA"), row("BBB"), ...(many ? Array.from({ length: 40 }, (_, i) => row(`P${i.toString().padStart(2, "0")}`)) : [])]
  const orders = [order("one", { customer: "cus_test", lines: rows.slice(1).map((p) => p.id) })]
  const snapshot = snapshotOf(rows, [], outOfStock)
  primeSnapshotMemory(snapshot, Date.now())
  const state = { price: 40 as number | null, stock: 10, status: "published", fail: "", omit: false, unavailable: new Set<string>(), membership: new Map(rows.map((p) => [p.id, p.variants ?? []])), prices: new Map<string, number>() }
  const graph = jest.fn(async ({ entity, filters }: { entity: string; filters: { id?: string[]; customer_id?: string } }) => {
    if (entity === "order") return { data: filters.customer_id === "cus_affinity" ? [order("affinity", { lines: ["SRC"] })] : orders }
    if (entity === "cart") return { data: [{ id: "cart_test", customer_id: "cus_test" }] }
    if (state.fail === entity) throw new Error("lookup unavailable")
    return { data: state.omit ? [] : (filters.id ?? []).map((id) => entity === "product"
      ? { id, handle: id.toLowerCase(), title: id, status: state.status, sales_channels: [{ id: "sc_1" }], variants: state.membership.get(id) ?? [] }
      : { id, manage_inventory: true, calculated_price: { calculated_amount: state.prices.get(id) ?? state.price } }) }
  })
  jest.mocked(getWholeLineAvailability).mockImplementation(async (_query, { variant_ids }) => {
    if (state.fail === "availability") throw new Error("availability unavailable")
    return Object.fromEntries(variant_ids.map((id) => [id, { availability: state.unavailable.has(id) ? 0 : state.stock }])) as never
  })
  const add = jest.fn(async () => ({ result: {} }))
  jest.mocked(addToCartWorkflow).mockReturnValue({ run: add } as never)
  return { scope: { resolve: () => ({ graph }) as never }, state, snapshot, orders, add }
}

beforeEach(() => {
  resetSnapshotMemory()
})

const rails = ["also-bought", "for-you-anonymous", "for-you-customer", "for-you-cold", "buy-again", "recently-viewed"] as const
type Rail = typeof rails[number]
async function readRail(rail: Rail, scope: ReturnType<typeof harness>["scope"], limit = 2) {
  if (rail === "also-bought") return alsoBought(scope, "SRC", limit)
  if (rail === "buy-again") return buyAgain(scope, "cus_test", limit)
  if (rail === "recently-viewed") return recentlyViewed(scope, ["BBB", "AAA"])
  return forYou(scope, { customerId: rail === "for-you-customer" ? "cus_affinity" : null, viewedIds: rail === "for-you-cold" ? [] : ["SRC"], limit })
}

it.each(rails)("%s refreshes warmed prices, sell-out and restock without waiting for any TTL", async (rail) => {
  const { scope, state } = harness()
  expect((await readRail(rail, scope)).items[0].from_price).toBe(40)
  state.price = 27
  expect((await readRail(rail, scope)).items.every((card) => card.from_price === 27)).toBe(true)
  state.stock = 0
  const soldOut = (await readRail(rail, scope)).items
  if (rail === "recently-viewed") expect(soldOut.every((card) => !card.in_stock && card.from_price === 27)).toBe(true)
  else expect(soldOut).toEqual([])
  state.stock = 10
  expect((await readRail(rail, scope)).items[0]).toMatchObject({ from_price: 27, in_stock: true })
})

it.each(rails)("%s restores products sold out in the snapshot", async (rail) => {
  const { scope } = harness(["SRC_v1", "AAA_v1", "BBB_v1"])
  const result = await readRail(rail, scope)
  expect(result.items.length).toBeGreaterThan(0)
  expect(result.items.every((card) => card.in_stock && card.from_price === 40)).toBe(true)
})

describe.each(rails)("%s fails closed", (rail) => {
  it.each(["product", "product_variant", "availability", "missing-rows", "missing-price"])("never restores snapshot prices after %s", async (failure) => {
    const { scope, state } = harness()
    await readRail(rail, scope)
    if (failure === "missing-rows") state.omit = true
    else if (failure === "missing-price") state.price = null
    else state.fail = failure
    expect((await readRail(rail, scope)).items).toEqual([])
  })
  it("drops a product unpublished after warming", async () => {
    const { scope, state } = harness()
    await readRail(rail, scope)
    state.status = "draft"
    expect((await readRail(rail, scope)).items).toEqual([])
  })
})

it.each(["similar", "co_purchase", "popular", "for-you"])("restores a snapshot-sold-out candidate through %s", async (path) => {
  const { scope, snapshot } = harness(["AAA_v1", "BBB_v1"])
  if (path === "co_purchase") snapshot.co.SRC = [{ id: "AAA", count: 2, score: 1 }]
  const result = path === "for-you"
    ? await forYou(scope, { customerId: null, viewedIds: ["SRC"], limit: 2 })
    : await alsoBought(scope, path === "popular" ? "unknown" : "SRC", 2)
  expect(result.items.map((card) => card.id)).toContain("AAA")
  expect(result.items.find((card) => card.id === "AAA")).toMatchObject({ in_stock: true, from_price: 40 })
})

it.each(["also-bought", "for-you-anonymous", "buy-again"] as const)("%s fills beyond six unavailable spare candidates and the first lookup batch", async (rail) => {
  const { scope, state } = harness([], true)
  state.unavailable = new Set(["AAA_v1", "BBB_v1", ...Array.from({ length: 28 }, (_, i) => `P${i.toString().padStart(2, "0")}_v1`)])
  expect((await readRail(rail, scope, 2)).items).toHaveLength(2)
})

it.each(["product", "availability", "missing-price", "missing-rows"])("reorder does no cart work after a warmed %s lookup fails", async (failure) => {
  const { scope, state, add } = harness()
  const input = { customer_id: "cus_test", order_id: "one", cart_id: "cart_test" }
  await reorderIntoCart(scope, input)
  if (failure === "missing-price") state.price = null
  else if (failure === "missing-rows") state.omit = true
  else state.fail = failure
  expect((await reorderIntoCart(scope, input)).added).toEqual([])
  expect(add).toHaveBeenCalledTimes(1)
})

it("never fills a cart that was paid at the main store: a named one is not found, and the customer's newest makes room for a new one", async () => {
  const { scope, add } = harness()
  const paid = new Set(["cart_test"])
  const bridge = { options: { role: "sub-brand" }, findRecord: async (_namespace: string, key: string) => paid.has(key), records: async () => [] }
  const joined = { resolve: (key: string) => (key === "octocartBridge" ? bridge : scope.resolve()) as never }
  const create = jest.fn(async () => ({ result: { id: "cart_new" } }))
  jest.mocked(createCartWorkflow).mockReturnValue({ run: create } as never)
  const input = { customer_id: "cus_test", order_id: "one", sales_channel_ids: ["sc_1"] }
  await expect(reorderIntoCart(joined, { ...input, cart_id: "cart_test" })).rejects.toThrow("Cart not found")
  expect(add).not.toHaveBeenCalled()
  expect(await reorderIntoCart(joined, input)).toMatchObject({ cart_id: "cart_new", cart_created: true })
  expect(add).toHaveBeenLastCalledWith({ input: { cart_id: "cart_new", items: expect.any(Array) } })
  paid.clear()
  expect(await reorderIntoCart(joined, input)).toMatchObject({ cart_id: "cart_test", cart_created: false })
  expect(create).toHaveBeenCalledTimes(1)
})

it("refreshes recent-order availability and reorder quantities after warming", async () => {
  const { scope, state, add } = harness()
  const input = { customer_id: "cus_test", order_id: "one", cart_id: "cart_test" }
  expect((await buyAgain(scope, "cus_test", 1)).recent_orders[0].available_count).toBe(2)
  expect((await reorderIntoCart(scope, input)).added).toHaveLength(2)
  state.stock = 0
  expect((await buyAgain(scope, "cus_test", 1)).recent_orders[0].available_count).toBe(0)
  expect((await reorderIntoCart(scope, input)).added).toEqual([])
  expect(add).toHaveBeenCalledTimes(1)
  state.stock = 10
  state.fail = "product_variant"
  expect((await buyAgain(scope, "cus_test", 1)).recent_orders[0].available_count).toBe(0)
  expect((await reorderIntoCart(scope, input)).added).toEqual([])
  state.fail = ""
  expect((await reorderIntoCart(scope, input)).added).toHaveLength(2)
})

it("uses the current alternative size and partial reorder quantity after warming", async () => {
  const { scope, state, add, orders } = harness()
  state.membership.get("AAA")!.push({ id: "AAA_large", title: "1oz", metadata: { denomination: 1 } })
  await buyAgain(scope, "cus_test", 2)
  await reorderIntoCart(scope, { customer_id: "cus_test", order_id: "one", cart_id: "cart_test" })
  state.price = 27
  state.unavailable.add("AAA_v1")
  const result = await buyAgain(scope, "cus_test", 2)
  expect(result.items.find((card) => card.id === "AAA")).toMatchObject({
    from_price: 27,
    variant: { in_stock: false, price: 27 },
    alternative_variant: { id: "AAA_large", in_stock: true, price: 27 },
  })
  expect(result.recent_orders[0].available_count).toBe(1)
  state.unavailable.clear()
  for (const item of orders[0].items ?? []) item.quantity = 5
  state.stock = 3
  const reordered = await reorderIntoCart(scope, { customer_id: "cus_test", order_id: "one", cart_id: "cart_test" })
  expect(reordered.adjusted).toHaveLength(2)
  expect(reordered.adjusted[0]).toMatchObject({ requested: 5, quantity: 3 })
  expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ input: { cart_id: "cart_test", items: [
    { variant_id: "AAA_v1", quantity: 3 }, { variant_id: "BBB_v1", quantity: 3 },
  ] } }))
})

it("does not revive missing variants through partial or empty live overlays", () => {
  const snapshot = snapshotOf([row("AAA", { sizes: [{ id: "small", denomination: 0.125 }, { id: "large", denomination: 1 }] })])
  const live = new Map([["large", { price: 70, in_stock: false, available: 0 }]])
  expect(overlayProduct(snapshot.products.AAA, new Map())).toMatchObject({ from_price: null, in_stock: false })
  expect(overlayProduct(snapshot.products.AAA, live).variants[0]).toMatchObject({ price: null, in_stock: false })
  const orders = [order("one", { lines: [{ product: "AAA", variant: "small" }] })]
  expect(buildBuyAgainCards(aggregateHistory(orders, snapshot, NOW), snapshot, live, 2)).toEqual([])
  expect(summarizeRecentOrders(orders, snapshot, live, 3)[0].available_count).toBe(0)
  expect(planReorder(orders[0], snapshot, live).add).toEqual([])
})

it("fails closed without a sales channel and rejects invalid calculated prices", async () => {
  const { scope, snapshot, state } = harness()
  expect(await loadLiveVariants(scope, { ...snapshot, sales_channel_id: null }, ["AAA_v1"])).toEqual(
    new Map([["AAA_v1", { price: null, in_stock: false, available: 0 }]])
  )
  for (const price of [NaN, Infinity, -1]) {
    state.price = price
    expect((await recentlyViewed(scope, ["AAA"])).items).toEqual([])
  }
  state.price = 0
  expect((await recentlyViewed(scope, ["AAA"])).items[0].from_price).toBe(0)
})


it.each(rails)("%s replaces snapshot variant membership on every warmed request", async (rail) => {
  const { scope, state, snapshot } = harness()
  await readRail(rail, scope)
  state.membership.set("AAA", [{ id: "AAA_v2", title: "New size", metadata: { denomination: 0.25 } }])
  state.membership.set("BBB", [{ id: "BBB_v2", title: "New size", metadata: { denomination: 0.25 } }])
  state.membership.set("SRC", [{ id: "SRC_v2", title: "New size", metadata: { denomination: 0.25 } }])
  state.unavailable.add("SRC_v1")
  state.prices.set("SRC_v2", 27)
  state.unavailable.add("AAA_v1")
  state.unavailable.add("BBB_v1")
  state.prices.set("AAA_v2", 27)
  state.prices.set("BBB_v2", 27)
  const result = await readRail(rail, scope)
  expect(result.items).toHaveLength(2)
  expect(result.items.every((card) => card.in_stock && card.from_price === 27)).toBe(true)
  expect(snapshot.products.AAA.variants.map((v) => v.id)).toEqual(["AAA_v1"])
  state.membership.set("SRC", [])
  state.membership.set("AAA", [])
  state.membership.set("BBB", [])
  expect((await readRail(rail, scope)).items).toEqual([])
})

it.each(rails)("%s computes the minimum over new sizes even when old sizes remain available", async (rail) => {
  const { scope, state } = harness()
  await readRail(rail, scope)
  for (const id of ["SRC", "AAA", "BBB"]) {
    state.membership.get(id)!.push({ id: `${id}_v2`, title: "New size", metadata: { denomination: 0.25 } })
    state.prices.set(`${id}_v2`, 27)
  }
  expect((await readRail(rail, scope)).items.map((card) => card.from_price)).toEqual([27, 27])
})

it.each(["native", "legacy"])("resolves %s orders against current membership before buy again and reorder", async (kind) => {
  const { scope, state, orders, snapshot, add } = harness()
  await buyAgain(scope, "cus_test", 2)
  state.membership.set("AAA", [{ id: "AAA_v2", title: "New size", metadata: { denomination: 0.25 } }])
  state.prices.set("AAA_v2", 27)
  snapshot.legacy_ids.old_aaa = "AAA"
  orders[0].items = [kind === "native"
    ? { product_id: "AAA", variant_id: "AAA_v2", quantity: 5 }
    : { metadata: { legacy_product_id: "old_aaa", legacy_denomination: 0.25 }, quantity: 5 }]
  const response = await buyAgain(scope, "cus_test", 2)
  expect(response.items[0].variant).toMatchObject({ id: "AAA_v2", title: "New size", denomination: 0.25, price: 27, in_stock: true })
  expect(response.recent_orders[0].available_count).toBe(1)
  state.stock = 3
  const input = { customer_id: "cus_test", order_id: "one", cart_id: "cart_test" }
  expect((await reorderIntoCart(scope, input)).adjusted[0]).toMatchObject({ variant_id: "AAA_v2", requested: 5, quantity: 3 })
  expect(add).toHaveBeenLastCalledWith({ input: { cart_id: "cart_test", items: [{ variant_id: "AAA_v2", quantity: 3 }] } })
  state.membership.set("AAA", [])
  expect((await buyAgain(scope, "cus_test", 2)).recent_orders[0].available_count).toBe(0)
  expect((await reorderIntoCart(scope, input)).skipped[0].reason).toBe("size_unavailable")
  expect(add).toHaveBeenCalledTimes(1)
})
