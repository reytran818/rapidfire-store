const availability = jest.fn(async (..._args: unknown[]) => ({}))
jest.mock("../../../lib/deals/catalog", () => ({
  variantAvailability: (...args: unknown[]) => availability(...args),
}))
// Execute the actual read-only step without booting the workflow engine or a database.
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: (_name: string, handler: unknown) => handler,
  createWorkflow: () => ({}),
  StepResponse: class {
    constructor(public result: unknown) {}
  },
  WorkflowResponse: class {},
}))
import { readCatalogSummaryStep, SUMMARY_FIELDS, SUMMARY_READS } from "../index"

it("reads only published products in the key's channel, pages all lean facts and reads per-location stock like Deals", async () => {
  const graph = jest.fn(async (args) => {
    if (args.entity === "region")
      return { data: [{ id: "reg_test", currency_code: "usd" }] }
    if (args.entity === "product_sales_channel")
      return {
        data:
          args.pagination.skip === 0
            ? Array.from({ length: 500 }, (_, i) => ({ product_id: `p${i}` }))
            : [{ product_id: "last" }],
      }
    return {
      data: args.filters.id.includes("p0")
        ? Array.from({ length: 500 }, (_, i) => ({
            id: `p${i}`,
            variants: [{ id: `v${i}` }],
          }))
        : [{ id: "last" }],
    }
  })
  await (readCatalogSummaryStep as unknown as Function)(
    { region_id: "reg_test", sales_channel_id: "sc_test", window_days: 30 },
    { container: { resolve: () => ({ graph }) } }
  )
  const reads = graph.mock.calls
    .map(([args]) => args)
    .filter((args) => args.entity === "product")
  // Three lean projections per chunk (no category x variant row explosion), together exactly SUMMARY_FIELDS.
  expect(reads).toHaveLength(6)
  expect(reads[0]).toMatchObject({
    filters: {
      status: "published",
      id: expect.arrayContaining(["p0", "p499"]),
    },
    pagination: { take: 500 },
  })
  expect(reads.slice(0, 3).every((r) => r.filters.id.includes("p0") && r.filters.status === "published")).toBe(true)
  expect(reads.slice(3).every((r) => r.filters.id.length === 1 && r.filters.id[0] === "last")).toBe(true)
  const linkReads = graph.mock.calls
    .map(([args]) => args)
    .filter((args) => args.entity === "product_sales_channel")
  expect(linkReads[0].filters).toEqual({ sales_channel_id: ["sc_test"] })
  expect(linkReads[1].pagination.skip).toBe(500)
  expect([...new Set(reads.slice(0, 3).flatMap((r) => r.fields))].sort()).toEqual([...SUMMARY_FIELDS].sort())
  expect([...new Set(Object.values(SUMMARY_READS).flat())].sort()).toEqual([...SUMMARY_FIELDS].sort())
  // Only the variant projection carries the pricing context.
  expect(reads.slice(0, 3).filter((r) => r.context).map((r) => r.fields)).toEqual([SUMMARY_READS.variants])
  expect(SUMMARY_FIELDS).not.toEqual(
    expect.arrayContaining([
      "*",
      "variants.*",
      "strain_profile.*",
      "thumbnail",
      "description",
    ])
  )
  expect(availability).toHaveBeenCalledWith(
    expect.anything(),
    expect.arrayContaining(["v0", "v499"]),
    "sc_test"
  )
})

it("merges the three projections by product id, keeping products with no sizes or profile", async () => {
  const graph = jest.fn(async (args: Record<string, any>) => {
    if (args.entity === "region") return { data: [{ id: "reg_test", currency_code: "usd" }] }
    if (args.entity === "product_sales_channel") return { data: [{ product_id: "a" }, { product_id: "b" }] }
    if (args.fields.includes("created_at"))
      return { data: [
        { id: "a", created_at: "2026-11-30", metadata: {}, categories: [{ handle: "flower" }] },
        { id: "b", created_at: "2026-11-29", metadata: {}, categories: [{ handle: "flower" }] },
      ] }
    if (args.fields.some((f: string) => f.startsWith("strain_profile")))
      return { data: [{ id: "a", strain_profile: { brands: ["acme"] } }, { id: "b", strain_profile: null }] }
    // A product that vanished between reads (unpublished) is never added back by a later projection.
    return { data: [
      { id: "a", variants: [{ id: "va", manage_inventory: false, calculated_price: { calculated_amount: 10, original_amount: 10 } }] },
      { id: "b", variants: [] },
      { id: "ghost", variants: [{ id: "vg", manage_inventory: false, calculated_price: { calculated_amount: 1, original_amount: 1 } }] },
    ] }
  })
  const out = (await (readCatalogSummaryStep as unknown as Function)(
    { region_id: "reg_test", sales_channel_id: "sc_test", window_days: 30 },
    { container: { resolve: () => ({ graph }) } }
  )) as { result: { categories: Array<{ handle: string; count: number; available: number }>; brands: Array<{ slug: string; count: number }> } }
  expect(out.result.categories).toEqual([{ handle: "flower", count: 2, available: 1 }])
  expect(out.result.brands.map((b) => b.slug)).toEqual(["acme"])
  expect(availability).toHaveBeenLastCalledWith(expect.anything(), ["va"], "sc_test")
})
