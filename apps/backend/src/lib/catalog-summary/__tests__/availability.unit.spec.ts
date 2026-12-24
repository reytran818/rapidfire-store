jest.mock("@medusajs/medusa/core-flows", () => ({}))

// Exercise the production workflow step and its real catalog/stock readers with fixture persistence.
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: (_name: string, handler: unknown) => handler,
  createWorkflow: () => ({}),
  StepResponse: class { constructor(public result: unknown) {} },
  WorkflowResponse: class {},
}))
import { readCatalogSummaryStep } from "../../../workflows/catalog-summary"

it("excludes split-location sizes and zero-variant products from available counts and rail ids", async () => {
  const levels = [{ location_id: "loc_a", available_quantity: 4 }, { location_id: "loc_b", available_quantity: 3 }]
  const graph = jest.fn(async ({ entity }: { entity: string }) => {
    if (entity === "region") return { data: [{ currency_code: "usd" }] }
    if (entity === "product_sales_channel") return { data: [{ product_id: "pool" }, { product_id: "empty" }] }
    if (entity === "sales_channel_locations") return { data: levels.map(l => ({ stock_location_id: l.location_id })) }
    if (entity === "product_variant_inventory_items") return { data: [{ variant_id: "var_size", required_quantity: 7, inventory: { location_levels: levels } }] }
    if (entity === "product") return { data: ["pool", "empty"].map(id => ({
      id, created_at: new Date().toISOString(), categories: [{ handle: "flower" }], strain_profile: { brands: ["brand"] },
      variants: id === "pool" ? [{ id: "var_size", manage_inventory: true, calculated_price: { calculated_amount: 30, original_amount: 30 } }] : [],
    })) }
    throw new Error(`Unexpected entity ${entity}`)
  })
  const read = async () => (readCatalogSummaryStep as unknown as Function)(
    { region_id: "reg_1", sales_channel_id: "sc_1", window_days: 30 },
    { container: { resolve: () => ({ graph }) } }
  )
  expect((await read()).result).toMatchObject({
    categories: [{ handle: "flower", count: 2, available: 0 }],
    brands: [{ slug: "brand", count: 2, available: 0 }],
    rails: [{ key: "category:flower", count: 2, ids: [] }],
  })
  levels[0].available_quantity = 7
  expect((await read()).result).toMatchObject({
    categories: [{ count: 2, available: 1 }], brands: [{ count: 2, available: 1 }],
    rails: [{ key: "category:flower", ids: ["pool"] }, { key: "new", ids: ["pool"] }],
  })
})
