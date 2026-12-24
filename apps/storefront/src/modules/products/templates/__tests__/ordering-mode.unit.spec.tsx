import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ProductTemplate from ".."

jest.mock("@lib/data/catalog", () => ({ getCatalogMeta: async () => ({ brandNames: {} }) }))
jest.mock("@lib/util/product-detail", () => ({ toDetailProduct: () => ({ title: "Product" }) }))
jest.mock("@lib/seo/json-ld", () => ({ breadcrumbLd: () => ({}) }))
jest.mock("next/navigation", () => ({ notFound: jest.fn() }))
jest.mock("@modules/seo/json-ld", () => () => null)
jest.mock("@modules/reviews/product-reviews", () => () => null)
jest.mock("@modules/products/components/related-products", () => () => null)
jest.mock("@modules/personal/also-bought-section", () => () => null)
jest.mock("@modules/personal/recently-viewed-section", () => () => null)
jest.mock("@modules/products/components/product-detail", () => ({
  __esModule: true,
  default: ({ orderingDisabled = false }: { orderingDisabled?: boolean }) => (
    <button disabled={orderingDisabled}>Add to cart</button>
  ),
}))

const originalDemoMode = process.env.NEXT_PUBLIC_DEMO_MODE
afterEach(() => {
  if (originalDemoMode === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE
  else process.env.NEXT_PUBLIC_DEMO_MODE = originalDemoMode
})

it.each([
  ["true", true],
  ["false", false],
  [undefined, false],
  ["1", false],
] as const)("direct product host uses demo flag %s as disabled=%s", async (flag, disabled) => {
  if (flag === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE
  else process.env.NEXT_PUBLIC_DEMO_MODE = flag
  const view = await ProductTemplate({
    product: { id: "product", handle: "product" } as never,
    region: { currency_code: "usd" } as never,
    countryCode: "us",
  })
  expect(renderToStaticMarkup(view as React.ReactElement).includes('disabled=""')).toBe(disabled)
})
