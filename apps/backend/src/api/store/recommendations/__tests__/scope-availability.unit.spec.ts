jest.mock("@medusajs/framework/http", () => ({
  ...jest.requireActual("@medusajs/framework/http"),
  authenticate: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}))
jest.mock("@medusajs/medusa/core-flows", () => ({
  addToCartWorkflow: () => ({ run: async () => ({}) }),
  createCartWorkflow: () => ({ run: async () => ({ result: { id: "cart_new" } }) }),
}))
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { GET as alsoBought } from "../also-bought/route"
import { GET as buyAgain } from "../buy-again/route"
import { GET as forYouGet, POST as forYouPost } from "../for-you/route"
import { GET as recentGet, POST as recentPost } from "../recently-viewed/route"
import { POST as reorder } from "../reorder/route"
import { primeSnapshotMemory, resetSnapshotMemory } from "../../../../lib/recommendations/snapshot-store"
import { order, row, snapshotOf } from "../../../../lib/recommendations/__tests__/fixtures"

const routes = [
  ["also-bought", alsoBought], ["buy-again", buyAgain], ["for-you GET", forYouGet],
  ["for-you POST", forYouPost], ["recent GET", recentGet], ["recent POST", recentPost], ["reorder", reorder],
] as const

function fixture() {
  resetSnapshotMemory()
  primeSnapshotMemory(snapshotOf([row("SOURCE"), row("PRODUCT")]), Date.now())
  const state = { channels: ["sc_1", "sc_b"], sourceChannels: null as string[] | null, left: 7, right: 0, defaultStock: 0, omitCart: false, cartChannel: "sc_b" as string | null }
  const graph = jest.fn(async ({ entity, filters }: { entity: string; filters: Record<string, any> }) => {
    if (entity === "order") return { data: [order("order_test", { customer: "cus_test", lines: ["PRODUCT"] })] }
    if (entity === "cart") {
      const cart = { id: "cart_test", sales_channel_id: state.cartChannel, customer_id: "cus_test" }
      const wanted = filters.sales_channel_id
      // Like the database: a null channel never matches a channel filter.
      return { data: wanted && !(Array.isArray(wanted) ? wanted : [wanted]).includes(cart.sales_channel_id) ? [] : [cart] }
    }
    if (entity === "product") return { data: filters.id.map((id: string) => ({
      id, handle: id.toLowerCase(), title: id, status: "published", sales_channels: (id === "SOURCE" ? state.sourceChannels ?? state.channels : state.channels).map(id => ({ id })), variants: [{ id: `${id}_v1` }],
    })) }
    if (entity === "product_variant") return { data: filters.id.map((id: string) => ({ id, manage_inventory: true, calculated_price: { calculated_amount: 40 } })) }
    if (entity === "sales_channel_locations") return { data: (filters.sales_channel_id === "sc_b" ? ["loc_left", "loc_right"] : ["loc_default"]).map(id => ({ stock_location_id: id })) }
    if (entity === "product_variant_inventory_items") return { data: filters.variant_id.map((id: string) => ({
      variant_id: id, required_quantity: 7, inventory: { location_levels: [
        { location_id: "loc_left", available_quantity: state.left }, { location_id: "loc_right", available_quantity: state.right },
        { location_id: "loc_default", available_quantity: state.defaultStock },
      ] },
    })) }
    throw new Error(`Unexpected entity ${entity}`)
  })
  const scope = { resolve: (key: string) => key === ContainerRegistrationKeys.PG_CONNECTION
    ? { raw: async () => ({ rows: [{ order_id: "order_test", total: 40 }] }) } : { graph } }
  const read = async (handler: typeof alsoBought, channels: string[] | undefined = ["sc_b"]) => {
    const res = { json: jest.fn(), setHeader: jest.fn() }
    await handler({
      query: { product_id: "SOURCE", ids: "PRODUCT", limit: "1" },
      body: { product_ids: ["PRODUCT"], order_id: "order_test", cart_id: state.omitCart ? undefined : "cart_test", limit: 1 },
      auth_context: { actor_id: "cus_test", actor_type: "customer" },
      publishable_key_context: channels === undefined ? undefined : { sales_channel_ids: channels }, scope,
    } as never, res as never)
    return res.json.mock.calls[0][0]
  }
  return { state, graph, read }
}

it.each(routes)("%s uses requesting channel stock and hides a product immediately after removing its channel link", async (name, handler) => {
  const f = fixture()
  const cards = (body: any) => name === "reorder" ? body.added : body.items
  expect(cards(await f.read(handler))).toHaveLength(1)
  f.state.channels = ["sc_1"]
  f.state.defaultStock = 70
  expect(cards(await f.read(handler))).toEqual([])
})

it.each(routes)("%s rejects empty and missing key scopes before catalog access", async (_name, handler) => {
  const f = fixture()
  for (const channels of [[], undefined]) {
    // Explicit undefined must bypass the fixture's default parameter.
    const res = { json: jest.fn(), setHeader: jest.fn() }
    await expect(handler({ query: { product_id: "SOURCE" }, body: { order_id: "order_test" },
      auth_context: { actor_id: "cus_test", actor_type: "customer" }, scope: { resolve: () => ({ graph: f.graph }) },
      publishable_key_context: channels ? { sales_channel_ids: channels } : undefined,
    } as never, res as never)).rejects.toThrow(/sales channel/i)
  }
  expect(f.graph).not.toHaveBeenCalled()
})

it.each(routes)("%s does not combine split-location pool stock", async (name, handler) => {
  const f = fixture()
  f.state.left = 4
  f.state.right = 3
  const body = await f.read(handler)
  if (name.startsWith("recent")) expect(body.items).toEqual([expect.objectContaining({ in_stock: false })])
  else expect(name === "reorder" ? body.added : body.items).toEqual([])
  f.state.left = 7
  const restored = await f.read(handler)
  expect(name === "reorder" ? restored.added : restored.items).toHaveLength(1)
})

it("does not use stock from a key channel where the product is not sold", async () => {
  const f = fixture()
  f.state.channels = ["sc_1"]
  expect((await f.read(recentPost, ["sc_1", "sc_b"])).items).toEqual([expect.objectContaining({ in_stock: false })])
  f.state.channels.push("sc_b")
  expect((await f.read(recentPost, ["sc_1", "sc_b"])).items).toEqual([expect.objectContaining({ in_stock: true })])
})

it("reorders against the existing cart channel even when it is not the key's first channel", async () => {
  const f = fixture()
  expect((await f.read(reorder, ["sc_1", "sc_b"])).added).toHaveLength(1)
  await expect(f.read(reorder, ["sc_1"])).rejects.toThrow(/sales channel/i)
})

it("without a cart id, reorder reuses only an open cart inside the key's channels", async () => {
  const f = fixture()
  f.state.omitCart = true
  const body = await f.read(reorder, ["sc_1", "sc_b"])
  expect(body.cart_id).toBe("cart_test")
  expect(body.cart_created).toBe(false)
})

it.each([["a cart in another channel", "sc_b"], ["a cart with no channel", null]])(
  "without a cart id, reorder creates a fresh cart in the key's channel instead of reusing %s",
  async (_label, cartChannel) => {
    const f = fixture()
    f.state.omitCart = true
    f.state.cartChannel = cartChannel
    f.state.channels = ["sc_1"]
    f.state.defaultStock = 7
    const body = await f.read(reorder, ["sc_1"])
    expect(body.cart_id).toBe("cart_new")
    expect(body.cart_created).toBe(true)
    const cartCall = f.graph.mock.calls.find(([a]: any) => a.entity === "cart")![0] as any
    expect(cartCall.filters.sales_channel_id).toEqual(["sc_1"])
  })

it("does not expose an out-of-channel viewed product through a For you reason", async () => {
  const f = fixture()
  f.state.sourceChannels = ["sc_1"]
  const res = { json: jest.fn(), setHeader: jest.fn() }
  await forYouPost({
    query: {}, body: { viewed: ["SOURCE"], limit: 1 },
    publishable_key_context: { sales_channel_ids: ["sc_b"] }, scope: { resolve: () => ({ graph: f.graph }) },
  } as never, res as never)
  const body = res.json.mock.calls[0][0]
  expect(body.based_on.viewed).toBe(false)
  expect(body.items).toEqual([expect.objectContaining({ reason: "Popular in Flower" })])
})
