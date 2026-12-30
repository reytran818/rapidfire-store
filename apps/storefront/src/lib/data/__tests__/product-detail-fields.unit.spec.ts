jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: {} }))
jest.mock("../products", () => ({ listProducts: jest.fn() }))
jest.mock("../regions", () => ({
  getRegion: jest.fn(async () => ({ id: "region", currency_code: "usd" })),
}))
jest.mock("../catalog", () => ({
  ...jest.requireActual("../catalog"),
  getCatalogMeta: jest.fn(async () => ({ brandNames: {} })),
}))
jest.mock("@modules/products/templates", () => ({ __esModule: true, default: jest.fn() }))

import ProductPage from "../../../app/[countryCode]/(main)/products/[handle]/page"
import { toDetailProduct } from "@lib/util/product-detail"
import { getProductDetail } from "../product-detail"
import { listProducts } from "../products"

const variants = [
  { id: "small", title: "0.125oz", manage_inventory: true, allow_backorder: false, inventory_quantity: 8, amount: 70 },
  { id: "medium", title: "0.25oz", manage_inventory: true, allow_backorder: false, inventory_quantity: 0, amount: 130 },
  { id: "large", title: "0.5oz", manage_inventory: true, allow_backorder: true, inventory_quantity: 0, amount: 240 },
  { id: "full", title: "1oz", manage_inventory: false, allow_backorder: false, inventory_quantity: 0, amount: 450 },
]

beforeEach(() => {
  jest.mocked(listProducts).mockImplementation(async ({ queryParams }) => {
    // Medusa's explicit field projection omits variant scalars unless requested.
    const fields = new Set(queryParams?.fields?.split(",").map(field => field.replace(/^[+*]/, "")))
    const product = {
      id: "product", handle: "catalog-product", title: "Catalog product", metadata: { unit: "oz" },
      variants: variants.map(({ amount, ...variant }) => ({
        id: variant.id,
        manage_inventory: variant.manage_inventory,
        ...Object.fromEntries(Object.entries({
          ...variant,
          metadata: {},
          calculated_price: { calculated_amount: amount, original_amount: amount, currency_code: "usd" },
        }).filter(([key]) => fields.has(`variants.${key}`))),
      })),
    }
    return { response: { products: [product], count: 1 }, nextPage: null, queryParams } as never
  })
})

it.each(["page", "modal"] as const)("%s retains stored size labels, stock flags and calculated prices", async entry => {
  const detail = entry === "modal"
    ? await getProductDetail("catalog-product", "us")
    : toDetailProduct((await ProductPage({ params: Promise.resolve({ countryCode: "us", handle: "catalog-product" }) })).props.product, {}, "usd")

  expect(detail?.variants.map(({ label, purchasable, stock, price }) => ({ label, purchasable, stock, price }))).toEqual([
    { label: "3.5 g", purchasable: true, stock: 8, price: 70 },
    { label: "7 g", purchasable: false, stock: 0, price: 130 },
    { label: "14 g", purchasable: true, stock: null, price: 240 },
    { label: "1 oz", purchasable: true, stock: null, price: 450 },
  ])
  expect(listProducts).toHaveBeenCalledWith(expect.objectContaining({ anonymous: true }))
})
