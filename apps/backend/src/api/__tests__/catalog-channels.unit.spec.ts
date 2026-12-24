import middlewares from "../middlewares"
import { storeProductRoutesMiddlewares } from "@medusajs/medusa/api/store/products/middlewares"
import { GET } from "@medusajs/medusa/api/store/products/route"

function fixture(channels = ["sc_store"], requested?: string | string[]) {
  const products = ["a", "b", "c"].map((id) => ({ id, handle: id, status: "published", variants: [] }))
  const links = new Map(products.map((p) => [p.id, ["sc_store"]]))
  const graph = jest.fn(async ({ entity, filters = {}, pagination = {} }: { entity: string; filters?: Record<string, any>; pagination?: Record<string, number> }) => {
    if (entity === "sales_channels") return { data: [{ id: "sc_store" }], metadata: { count: channels.length } }
    if (entity === "product_sales_channel") return { data: products.filter((p) =>
      links.get(p.id)?.some((id) => filters.sales_channel_id.includes(id)) && (!filters.product_id || filters.product_id.includes(p.id))
    ).map((p) => ({ product_id: p.id })) }
    if (entity !== "product") throw new Error(`Unexpected entity ${entity}`)
    const found = products.filter((p) => (!filters.id || filters.id.includes(p.id)) && (!filters.handle || p.handle === filters.handle))
    return { data: found.slice(pagination.skip ?? 0, (pagination.skip ?? 0) + (pagination.take ?? 100)), metadata: { count: found.length, skip: pagination.skip ?? 0, take: pagination.take ?? 100 } }
  })
  async function list(filters = {}, skip = 0, take = 100) {
    const req = {
      filterableFields: { ...filters }, validatedQuery: { sales_channel_id: requested },
      publishable_key_context: { sales_channel_ids: channels },
      queryConfig: { fields: ["id", "handle"], pagination: { skip, take } },
      scope: { resolve: () => ({ graph }) },
    }
    const res = { json: jest.fn() }
    const core = storeProductRoutesMiddlewares.find((r) => r.matcher === "/store/products")!
    // Run the installed pipeline after authentication and query validation.
    for (const middleware of core.middlewares!.slice(2)) await (middleware as Function)(req, res, () => undefined)
    for (const route of middlewares.routes ?? []) {
      if (route.matcher !== "/store/products") continue
      for (const middleware of route.middlewares ?? []) await (middleware as Function)(req, res, () => undefined)
    }
    await GET(req as never, res as never)
    return res.json.mock.calls[0][0]
  }
  return { list, links, graph }
}

it("removes a published product from fresh single-channel listings after de-listing", async () => {
  const f = fixture()
  expect((await f.list()).products.map((p: { id: string }) => p.id)).toEqual(["a", "b", "c"])
  f.links.set("b", [])
  expect((await f.list()).products.map((p: { id: string }) => p.id)).toEqual(["a", "c"])
})

it("filters channel membership before pagination and count", async () => {
  const f = fixture()
  f.links.set("a", [])
  expect(await f.list({}, 0, 1)).toMatchObject({ products: [{ id: "b" }], count: 2, offset: 0, limit: 1 })
  expect(await f.list({}, 1, 1)).toMatchObject({ products: [{ id: "c" }], count: 2, offset: 1 })
})

it.each([{ id: ["b"] }, { handle: "b" }])("cannot hydrate a de-listed product by %j", async (filters) => {
  const f = fixture()
  f.links.set("b", [])
  expect(await f.list(filters)).toMatchObject({ products: [], count: 0 })
})

it("returns an empty listing when the channel has no products", async () => {
  const f = fixture()
  for (const id of f.links.keys()) f.links.set(id, [])
  expect(await f.list()).toMatchObject({ products: [], count: 0 })
})

it("keeps a requested channel subset instead of widening to every key channel", async () => {
  const f = fixture(["sc_store", "sc_other"], "sc_other")
  f.links.set("c", ["sc_other"])
  expect((await f.list()).products.map((p: { id: string }) => p.id)).toEqual(["c"])
})

it("does not widen an explicit id filter across multiple key channels", async () => {
  const f = fixture(["sc_store", "sc_other"])
  f.links.set("c", ["sc_other"])
  expect((await f.list({ id: ["b", "c"] })).products.map((p: { id: string }) => p.id)).toEqual(["b", "c"])
})

it("rejects a requested channel outside the publishable key", async () => {
  await expect(fixture(["sc_store"], "sc_other").list()).rejects.toThrow("Requested sales channel is not part of the publishable key")
})

it("rejects a publishable key without configured channels", async () => {
  await expect(fixture([]).list()).rejects.toThrow("Publishable key needs to have a sales channel configured")
})
