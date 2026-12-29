import removeDemoData from "../remove-demo-data"

const mockDeleted: Record<string, unknown> = {}
jest.mock("@medusajs/medusa/core-flows", () => new Proxy({}, {
  get: (_t, name: string) => () => ({ run: async ({ input }: any) => { mockDeleted[name] = input } }),
}))

// A shop with the starter's records beside its own.
const shop: Record<string, any[]> = {
  product: [
    { id: "p_demo", handle: "sweatpants" }, { id: "p_imported", handle: "shorts", metadata: { legacy_id: "old_1" } }, { id: "p_staff", handle: "blue-dream" },
  ],
  product_category: [{ id: "c_demo", handle: "merch" }, { id: "c_staff", handle: "vapes" }],
  shipping_option: [
    { id: "s_demo", name: "Standard Shipping", service_zone: { fulfillment_set: { name: "European Warehouse delivery" } } },
    { id: "s_shop", name: "Standard Shipping", service_zone: { fulfillment_set: { name: "Rapidfire Warehouse delivery" } } },
  ],
  stock_location: [{ id: "l_demo", name: "European Warehouse" }, { id: "l_shop", name: "Rapidfire Warehouse" }],
  region: [{ id: "r_demo", name: "Europe", currency_code: "eur" }, { id: "r_shop", name: "United States", currency_code: "usd" }],
  store: [{ id: "store" }],
}
const graph = async ({ entity, filters = {} }: any) => ({
  data: shop[entity].filter((row) => Object.entries(filters).every(([key, value]) => (Array.isArray(value) ? value.includes(row[key]) : row[key] === value))),
})
const said: string[] = []
const container = { resolve: (key: string) => (key === "logger" ? { info: (line: string) => said.push(line) } : { graph }) }
const run = () => removeDemoData({ container, args: [] } as never)

beforeEach(() => {
  said.length = 0
  for (const key of Object.keys(mockDeleted)) delete mockDeleted[key]
})
afterEach(() => { delete process.env.REMOVE_DEMO_DATA })

it.each([undefined, "true", "yes"])("only lists the demo records with REMOVE_DEMO_DATA=%s", async (value) => {
  if (value) process.env.REMOVE_DEMO_DATA = value
  await run()
  expect(mockDeleted).toEqual({})
  expect(said.join("\n")).toContain("sweatpants (p_demo)")
  expect(said.join("\n")).not.toMatch(/p_staff|p_imported|s_shop|l_shop|r_shop|c_staff/)
})

it("deletes the demo records and nothing of the shop", async () => {
  process.env.REMOVE_DEMO_DATA = "delete"
  await run()
  expect(mockDeleted).toEqual({
    deleteProductsWorkflow: { ids: ["p_demo"] },
    deleteProductCategoriesWorkflow: ["c_demo"],
    deleteShippingOptionsWorkflow: { ids: ["s_demo"] },
    deleteStockLocationsWorkflow: { ids: ["l_demo"] },
    deleteRegionsWorkflow: { ids: ["r_demo"] },
    updateStoresWorkflow: expect.anything(),
  })
})
