import fs from "node:fs"
import path from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import StaticProductPhoto, { getProductPhotoAttributes } from "@modules/products/components/product-photo/static"

jest.mock("server-only", () => ({}), { virtual: true })

it.each([
  "products/components/rec-card/index.tsx",
  "products/components/product-detail/index.tsx",
  "products/components/thumbnail/index.tsx",
  "bag/components/bag-modal/index.tsx",
  "layout/components/search/panel.tsx",
  "layout/components/search/hit-card.tsx",
])("keeps %s on the shared no-upscaling photo path without contain overrides", (file) => {
  const source = fs.readFileSync(path.join(__dirname, "../../../modules", file), "utf8")
  expect(source).toMatch(/<ProductPhoto\s/)
  expect(source).not.toMatch(/object-contain|object-cover|<Image\s|<img\s/)
})

it.each(["deals/components/deal-product-details.tsx", "deals/templates/index.tsx"])(
  "keeps %s on the shared server-rendered product photo path",
  (file) => {
    const source = fs.readFileSync(path.join(__dirname, "../../../modules", file), "utf8")
    expect(source).toMatch(/<StaticProductPhoto\s/)
    expect(source).not.toMatch(/object-contain|object-cover|<Image\s|<img\s/)
  }
)

it.each(["deal-builder.tsx", "deal-card.tsx"])("keeps photo rendering out of the Deals client in %s", (file) => {
  const source = fs.readFileSync(path.join(__dirname, "../../../modules/deals/components", file), "utf8")
  expect(source).not.toMatch(/product-photo|<Image\s|<img\s|object-contain|object-cover/)
})

it("renders optimized responsive product photos without loading the client image component", () => {
  const attributes = getProductPhotoAttributes("/catalog/product.webp", { width: 96, height: 96 })!
  expect(attributes.src).toMatch(/^\/_next\/image\?url=/)
  expect(attributes.srcSet).toMatch(/ 1x, .* 2x$/)
  const markup = renderToStaticMarkup(createElement(StaticProductPhoto, { attributes }))
  expect(markup).toContain("object-scale-down object-center")
  expect(markup).toContain('alt=""')
  expect(markup).toContain('loading="lazy"')
  expect(markup).not.toMatch(/object-contain|object-cover/)
  const source = fs.readFileSync(path.join(__dirname, "../../../modules/products/components/product-photo/static.tsx"), "utf8")
  expect(source).toContain('import "server-only"')
  expect(source).not.toMatch(/from "next\/image"/)
})

it.each(["cart/components/item/index.tsx", "order/components/item/index.tsx", "account/components/order-card/index.tsx"])("routes %s through the same protected thumbnail", (file) => {
  expect(fs.readFileSync(path.join(__dirname, "../../../modules", file), "utf8")).toMatch(/<Thumbnail\s/)
})

// The original-layout card runs the studio photo edge to edge (DECISIONS.md "Original layout"). Only CardPhoto may crop,
// only for a photo that is not a recorded cut-out, and a cut-out goes through the shared contained ProductPhoto.
it("keeps the product tile on CardPhoto and CardPhoto's cut-out branch on the shared no-upscaling path", () => {
  const tile = fs.readFileSync(path.join(__dirname, "../../../modules/products/components/product-tile/index.tsx"), "utf8")
  expect(tile).toMatch(/<CardPhoto\s/)
  expect(tile).not.toMatch(/object-contain|object-cover|<Image\s|<img\s/)
  const card = fs.readFileSync(path.join(__dirname, "../../../modules/products/components/card-photo/index.tsx"), "utf8")
  expect(card).toMatch(/if \(cutout\) \{\s*return <ProductPhoto\s/)
})
