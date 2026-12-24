import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { productListingState } from "../checklist"
import { loadCatalogIndex } from "../../../lib/inventory/restock/catalog-index"
import { warehouseId } from "../../../lib/inventory/settle"

jest.mock("../../lab-data/load-products", () => ({
  loadProducts: jest.fn(async () => [
    { categories: ["Flower"], category_ids: ["pcat_flower"], profile: null, product_type: null, state: {}, meta: {} },
  ]),
}))
jest.mock("../../lab-data/coa-shared", () => ({
  strainService: () => ({ listCoaExtractions: async () => [] }),
}))
jest.mock("../../../lib/inventory/settle", () => ({ dbOf: () => ({}), warehouseId: jest.fn() }))
jest.mock("../../../lib/inventory/restock/catalog-index", () => ({ loadCatalogIndex: jest.fn() }))

const WAREHOUSE = "sloc_warehouse"

const draft = {
  id: "prod_draft",
  status: "draft",
  description: "A short description.",
  thumbnail: null,
  images: [],
  variants: [{ id: "var_1", title: "1 unit", manage_inventory: true, prices: [{ amount: 10, currency_code: "usd" }] }],
}

function containerFor(product: unknown, withGeneration = true): MedusaContainer {
  const generation = { applied_action: "created_draft", kind: "draft", output: null, image_count: 0, images: [] }
  return {
    resolve: (key: string) => {
      if (key === ContainerRegistrationKeys.QUERY) return { graph: async () => ({ data: [product] }) }
      if (key === "listingAssistant") return { listListingGenerations: async () => (withGeneration ? [generation] : []) }
      throw new Error(`unexpected ${key}`)
    },
  } as unknown as MedusaContainer
}

const index = (stocked: number | null) => ({
  items: [{ stocked, reserved: 0, variants: [{ variant_id: "var_1", required_quantity: 1, manage_inventory: true }] }],
})

describe("productListingState stock item", () => {
  beforeEach(() => {
    ;(warehouseId as jest.Mock).mockResolvedValue(WAREHOUSE)
  })

  it("reads stock only at the warehouse, and is not done when the warehouse holds none", async () => {
    ;(loadCatalogIndex as jest.Mock).mockResolvedValue(index(0))
    const state = await productListingState(containerFor(draft), "prod_draft")
    expect((loadCatalogIndex as jest.Mock).mock.calls.at(-1)[1]).toBe(WAREHOUSE)
    expect(state.checklist?.find((item) => item.key === "stock")?.done).toBe(false)
  })

  it("is done when the Rapidfire Warehouse holds stock", async () => {
    ;(loadCatalogIndex as jest.Mock).mockResolvedValue(index(3))
    const state = await productListingState(containerFor(draft), "prod_draft")
    expect(state.checklist?.find((item) => item.key === "stock")?.done).toBe(true)
  })

  it("is not done, and unknown rather than zero, with no warehouse", async () => {
    ;(warehouseId as jest.Mock).mockResolvedValue(null)
    const state = await productListingState(containerFor(draft), "prod_draft")
    expect(state.checklist?.find((item) => item.key === "stock")?.done).toBe(false)
  })

  it("gives a hand-made or imported draft (no assistant generation) a checklist too, and none to a published product with no generation", async () => {
    ;(loadCatalogIndex as jest.Mock).mockResolvedValue(index(3))
    const hand = await productListingState(containerFor(draft, false), "prod_draft")
    expect(hand.checklist?.map((i) => i.key)).toEqual(expect.arrayContaining(["brand", "category", "sales_channel", "stock"]))
    expect(hand.checklist?.find((i) => i.key === "brand")?.done).toBe(false)
    expect(hand.checklist?.find((i) => i.key === "category")?.done).toBe(true)
    const live = await productListingState(containerFor({ ...draft, status: "published" }, false), "prod_draft")
    expect(live.checklist).toBeNull()
  })
})
