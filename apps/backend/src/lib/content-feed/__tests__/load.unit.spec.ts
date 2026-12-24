import { loadProducts } from "../../../workflows/lab-data/load-products"
import { appliedCoaProductIds } from "../../../api/admin/lab-data/helpers"
import { loadCatalogIndex } from "../../inventory/restock/catalog-index"
import { dbOf, warehouseId } from "../../inventory/settle"
import { loadContentFeed } from "../load"
import { screenPostCopy } from "../post-check"

jest.mock("../../../workflows/lab-data/load-products", () => ({ loadProducts: jest.fn() }))
jest.mock("../../../api/admin/lab-data/helpers", () => ({ appliedCoaProductIds: jest.fn() }))
jest.mock("../../inventory/restock/catalog-index", () => ({ loadCatalogIndex: jest.fn() }))
jest.mock("../../inventory/settle", () => ({ dbOf: jest.fn(), warehouseId: jest.fn(), pgArray: jest.fn() }))

beforeEach(() => {
  jest.mocked(loadProducts).mockResolvedValue([{
    id: "prod_1", title: "Example Flower", handle: "example-flower", status: "published", profile: null, state: {}, meta: {},
  }] as never)
  jest.mocked(appliedCoaProductIds).mockResolvedValue(new Set())
  jest.mocked(warehouseId).mockResolvedValue("loc_store")
  jest.mocked(dbOf).mockReturnValue({ raw: async () => ({ rows: [] }) } as never)
  jest.mocked(loadCatalogIndex).mockResolvedValue({ items: [{
    stocked: 5, reserved: 0, variants: [{ variant_id: "var_1", required_quantity: 1, manage_inventory: true }],
  }] } as never)
})

it.each([
  { channels: [{ id: "sc_store" }], store: "sc_store", available: true },
  { channels: [], store: "sc_store", available: false },
  { channels: [{ id: "sc_other" }], store: "sc_store", available: false },
  { channels: undefined, store: "sc_store", available: false },
  { channels: [{ id: "sc_store" }], store: null, available: false },
])("screens Available now using confirmed channel membership: %p", async ({ channels, store, available }) => {
  const graph = jest.fn(async ({ entity, fields }) => {
    if (entity === "store") return { data: [{ default_sales_channel_id: store }] }
    const product = { id: "prod_1", variants: [{ id: "var_1" }], sales_channels: channels }
    return { data: [Object.fromEntries(Object.entries(product).filter(([key]) => fields.some((f: string) => f.split(".")[0] === key)))] }
  })
  const page = await loadContentFeed({ resolve: () => ({ graph }) } as never, { offset: 0, limit: 10 })
  expect(page.items).toHaveLength(1)
  const product = page.items[0]
  expect(product.in_stock).toBe(available ? true : null)
  const screening = screenPostCopy("Available now: Example Flower", { title: product.title, product })
  expect(screening.blocked).toBe(!available)
  expect(screening.violations.some((v) => v.rule === "availability_claim")).toBe(!available)
})
