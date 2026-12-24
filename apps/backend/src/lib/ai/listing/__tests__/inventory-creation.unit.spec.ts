import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createWorkflow, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { buildStockPlan, type SizesInput, type StockPlan } from "../apply"
import { createListingInventoryStep } from "../../../../workflows/listing/create-draft-product"

const workflow = createWorkflow("test-listing-stock-creation", (input: { product_id: string; stock: StockPlan }) => new WorkflowResponse(createListingInventoryStep(input)))

function fixture(sizes: SizesInput, existing: Array<Record<string, unknown>> = []) {
  const stock = buildStockPlan("Flower", "flower", sizes)
  const variants = stock.links.map((l, i) => ({ id: `variant_${i}`, sku: l.variant_sku }))
  const inventory = {
    createInventoryItems: jest.fn(async (items: Array<{ sku: string }>) => items.map((item, i) => ({ ...item, id: `item_${i}` }))),
    createInventoryLevels: jest.fn(async () => []),
    deleteInventoryItems: jest.fn(),
  }
  const link = { create: jest.fn(), dismiss: jest.fn() }
  const products = { updateProductVariants: jest.fn() }
  const scope = createMedusaContainer()
  for (const [key, value] of Object.entries({
    [Modules.INVENTORY]: inventory,
    [Modules.PRODUCT]: products,
    [ContainerRegistrationKeys.LINK]: link,
    [ContainerRegistrationKeys.QUERY]: { graph: jest.fn(async ({ entity }: { entity: string }) => ({ data: entity === "inventory_item" ? existing : entity === "stock_location" ? [{ id: "warehouse" }] : variants })) },
  })) scope.register(key, { resolve: () => value } as never)
  return { scope, stock, inventory, link, products }
}

const sizes = (unit: SizesInput["unit"], denominations: number[]): SizesInput => ({ unit, denominations, inventory_mode: "shared", net_weight: null, net_weight_unit: null, pack_size: null })

describe("listing inventory creation", () => {
  it.each([
    ["g", [1, 3.5, 7], [2, 7, 14]],
    ["oz", [0.125, 0.25, 1], [7, 14, 56]],
  ] as const)("writes exact %s links and the server-owned marker", async (unit, denominations, required) => {
    const f = fixture(sizes(unit, [...denominations]))
    const { errors } = await workflow(f.scope).run({ input: { product_id: "product", stock: f.stock }, throwOnError: false })
    expect(errors).toEqual([])
    expect(f.inventory.createInventoryItems).toHaveBeenCalledWith([{ sku: "flower-pool", title: "Flower (shared stock)", requires_shipping: true, metadata: { stock_unit: "half_gram" } }])
    expect(f.inventory.createInventoryLevels).toHaveBeenCalledWith([{ inventory_item_id: "item_0", location_id: "warehouse", stocked_quantity: 0 }])
    expect(f.link.create.mock.calls[0][0].map((link: any) => link.data.required_quantity)).toEqual([...required])
    expect(f.products.updateProductVariants).toHaveBeenCalledWith({ id: ["variant_0", "variant_1", "variant_2"] }, { manage_inventory: true })
  })
  it.each([
    ["g", [0.3, 1]],
    ["g", [0.0000001, 1]],
    ["oz", [0.1, 1]],
  ] as const)("rejects inexact %s pools before inventory creation", (unit, denominations) => {
    expect(() => fixture(sizes(unit, [...denominations]))).toThrow(/half-gram/)
  })
  it("reuses an explicitly marked pool without changing its stock unit", async () => {
    const f = fixture(sizes("g", [1, 3.5, 7]), [{ id: "old", sku: "flower-pool", metadata: { stock_unit: "half_gram" } }])
    const { errors } = await workflow(f.scope).run({ input: { product_id: "product", stock: f.stock }, throwOnError: false })
    expect(errors).toEqual([])
    expect(f.inventory.createInventoryItems).not.toHaveBeenCalled()
    expect(f.link.create.mock.calls[0][0].every((link: any) => link.inventory.inventory_item_id === "old")).toBe(true)
  })
  it("keeps pack inventory unmarked with the existing kit ratios", async () => {
    const f = fixture(sizes("unit", [1, 3, 5]))
    const { errors } = await workflow(f.scope).run({ input: { product_id: "product", stock: f.stock }, throwOnError: false })
    expect(errors).toEqual([])
    expect(f.inventory.createInventoryItems.mock.calls[0][0][0]).not.toHaveProperty("metadata")
    expect(f.link.create.mock.calls[0][0].map((link: any) => link.data.required_quantity)).toEqual([1, 3, 5])
  })
  it.each([
    ["g", null],
    ["unit", "half_gram"],
  ] as const)("refuses to reuse a %s pool with a different stock unit", async (unit, marker) => {
    const f = fixture(sizes(unit, [1, 3, 5]), [{ id: "old", sku: "flower-pool", metadata: marker ? { stock_unit: marker } : {} }])
    const { errors } = await workflow(f.scope).run({ input: { product_id: "product", stock: f.stock }, throwOnError: false })
    expect(errors?.[0].error.message).toMatch(/stock unit/)
    expect(f.link.create).not.toHaveBeenCalled()
    expect(f.inventory.createInventoryItems).not.toHaveBeenCalled()
  })
  it("keeps separately stocked weight sizes as whole packages", async () => {
    const f = fixture({ ...sizes("g", [1, 3.5, 7]), inventory_mode: "by_denomination" })
    const { errors } = await workflow(f.scope).run({ input: { product_id: "product", stock: f.stock }, throwOnError: false })
    expect(errors).toEqual([])
    expect(f.inventory.createInventoryItems.mock.calls[0][0].every((item) => !("metadata" in item))).toBe(true)
    expect(f.link.create.mock.calls[0][0].map((link: any) => link.data.required_quantity)).toEqual([1, 1, 1])
  })
})
