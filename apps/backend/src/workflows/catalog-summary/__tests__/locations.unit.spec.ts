// Execute the actual read-only step without booting the workflow engine or a database.
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: (_name: string, handler: unknown) => handler,
  createWorkflow: () => ({}),
  StepResponse: class {
    constructor(public result: unknown) {}
  },
  WorkflowResponse: class {},
}))
import { readCatalogSummaryStep } from "../index"

// A size that needs 5 units, with 3 at one channel location and 4 at another: 7 summed, but no single location can
// supply the line, so it is not purchasable (Medusa reserves at one location; Deals and search read it the same way).
it("catalog availability uses the best single location, never the sum across locations", async () => {
  const product = (id: string, variantId: string) => ({
    id, created_at: "2026-10-31", metadata: {}, categories: [{ handle: "flower" }], strain_profile: null,
    variants: [{ id: variantId, manage_inventory: true, calculated_price: { calculated_amount: 30, original_amount: 30 } }],
  })
  const graph = jest.fn(async (args: Record<string, any>) => {
    switch (args.entity) {
      case "region": return { data: [{ id: "reg_test", currency_code: "usd" }] }
      case "product_sales_channel": return { data: [{ product_id: "split" }, { product_id: "whole" }] }
      case "product": return { data: [product("split", "v_split"), product("whole", "v_whole")] }
      case "sales_channel_locations": return { data: [{ stock_location_id: "sloc_a" }, { stock_location_id: "sloc_b" }] }
      case "product_variant_inventory_items":
        return {
          data: [
            { variant_id: "v_split", required_quantity: 5, inventory: { location_levels: [
              { location_id: "sloc_a", available_quantity: 3 }, { location_id: "sloc_b", available_quantity: 4 },
            ] } },
            { variant_id: "v_whole", required_quantity: 5, inventory: { location_levels: [
              { location_id: "sloc_a", available_quantity: 3 }, { location_id: "sloc_b", available_quantity: 6 },
            ] } },
          ],
        }
      default: return { data: [] }
    }
  })
  const out = (await (readCatalogSummaryStep as unknown as Function)(
    { region_id: "reg_test", sales_channel_id: "sc_test", window_days: 30 },
    { container: { resolve: () => ({ graph }) } }
  )) as { result: { categories: Array<{ handle: string; count: number; available: number }>; rails: Array<{ key: string; ids: string[] }> } }
  expect(out.result.categories).toEqual([{ handle: "flower", count: 2, available: 1 }])
  expect(out.result.rails.find((r) => r.key === "category:flower")?.ids).toEqual(["whole"])
})
