import { pageMetadata } from "../metadata"

it.each([undefined, null, ""])("uses shipped preview images without a custom image (%s)", (image) => {
  const meta = pageMetadata({ path: "/us/store", description: "Browse products", image, origin: "https://shop.example.com" })
  expect(meta.openGraph).toMatchObject({ images: [{ url: "https://shop.example.com/opengraph-image.jpg" }] })
  expect(meta.twitter).toMatchObject({ images: ["https://shop.example.com/twitter-image.jpg"] })
})

it("keeps a product's own preview for both services", () => {
  const image = "https://cdn.example.com/product.jpg"
  const meta = pageMetadata({ path: "/us/products/item", description: "Product", image })
  expect(meta.openGraph).toMatchObject({ images: [{ url: image }] })
  expect(meta.twitter).toMatchObject({ images: [image] })
})
