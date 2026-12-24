import { GET as list } from "../route"
import { GET as detail } from "../[id]/route"
import { GET as variantList } from "../../product-variants/route"
import { GET as variantDetail } from "../../product-variants/[id]/route"

const routes = [["list", list], ["detail", detail], ["variant list", variantList], ["variant detail", variantDetail]] as const

function fixture() {
  const levels = [{ location_id: "loc_a", available_quantity: 4 }, { location_id: "loc_b", available_quantity: 3 }]
  const components = [{ variant_id: "var_size", required_quantity: 7, inventory: { location_levels: levels } }]
  const graph = jest.fn(async ({ entity }: { entity: string }) => {
    if (entity === "sales_channel_locations") return { data: levels.map(l => ({ stock_location_id: l.location_id })) }
    if (entity === "product_variant_inventory_items") return { data: components }
    if (entity === "variant") return { data: [{ id: "var_size", manage_inventory: true }], metadata: { count: 1, skip: 0, take: 20 } }
    if (entity === "product") return { data: [{ id: "prod_pool", variants: [{ id: "var_size", manage_inventory: true }] }], metadata: { count: 1, skip: 0, take: 20 } }
    throw new Error(`Unexpected entity ${entity}`)
  })
  const read = async (handler: typeof list, fields?: string[]) => {
    const variantResponse = handler === variantList || handler === variantDetail
    const res = { json: jest.fn() }
    await handler({
      params: { id: variantResponse ? "var_size" : "prod_pool" }, validatedQuery: {}, filterableFields: {},
      queryConfig: { fields: fields ?? ["id", variantResponse ? "inventory_quantity" : "variants.inventory_quantity"], pagination: { skip: 0, take: 20 } },
      publishable_key_context: { sales_channel_ids: ["sc_1"] },
      scope: { resolve: () => ({ graph }) },
    } as never, res as never)
    const body = res.json.mock.calls[0][0]
    return body.variant ?? body.variants?.[0] ?? (body.product ?? body.products[0]).variants[0]
  }
  return { read, levels, components, graph }
}

it.each(routes)("%s requires a whole size at one location and respects the limiting component", async (_name, handler) => {
  const f = fixture()
  expect(await f.read(handler)).toMatchObject({ inventory_quantity: 0 })
  f.levels[0].available_quantity = 21
  expect(await f.read(handler)).toMatchObject({ inventory_quantity: 3 })
  f.components.push({ variant_id: "var_size", required_quantity: 2, inventory: { location_levels: [{ location_id: "loc_b", available_quantity: 4 }] } })
  expect(await f.read(handler)).toMatchObject({ inventory_quantity: 2 })
  f.components[1].inventory.location_levels[0].available_quantity = 1
  expect(await f.read(handler)).toMatchObject({ inventory_quantity: 0 })
})

it("keeps ordinary product projections free of unrequested inventory reads", async () => {
  const f = fixture()
  await f.read(list, ["id", "variants.id"])
  expect(f.graph.mock.calls.map(([args]) => args.entity)).toEqual(["product"])
})

it.each(routes)("%s keeps unknown managed stock unavailable", async (_name, handler) => {
  const f = fixture()
  f.levels[0].available_quantity = Number.NaN
  expect(await f.read(handler)).toMatchObject({ inventory_quantity: 0 })
  f.components.length = 0
  expect(await f.read(handler)).toMatchObject({ inventory_quantity: null })
})

it("hydrates stored and reserved quantities through the installed inventory initialization hook", async () => {
  const path = require("node:path")
  const { BigNumber, toMikroORMEntity } = require("@medusajs/framework/utils")
  const root = path.dirname(require.resolve("@medusajs/inventory"))
  const model = require(path.join(root, "models/inventory-level")).default
  require(path.join(root, "utils/apply-decorators")).applyEntityHooks()
  const onInit = toMikroORMEntity(model).prototype.onInit
  const f = fixture()
  const original = f.graph.getMockImplementation()!
  f.graph.mockImplementation(async (args: { entity: string; fields?: string[] }) => {
    if (args.entity !== "product_variant_inventory_items") return original(args)
    const level: Record<string, unknown> = {}
    for (const [field, value] of [["stocked_quantity", 21], ["reserved_quantity", 7]] as const) {
      if (args.fields?.includes("inventory.location_levels.*") || args.fields?.includes(`inventory.location_levels.${field}`)) {
        level[field] = value
        level[`raw_${field}`] = new BigNumber(value).raw
      }
    }
    onInit.call(level)
    f.levels[0].available_quantity = level.available_quantity as number
    return original(args)
  })
  expect(await f.read(list)).toMatchObject({ inventory_quantity: 2 })
})
