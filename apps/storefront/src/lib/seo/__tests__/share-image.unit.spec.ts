import { productShareImage } from "../share-image"

const cutoutMeta = (url: string) => ({ product_photo_dimensions: [{ url, width: 800, height: 800 }] })

describe("productShareImage", () => {
  it("points a product with a cut-out thumbnail at its flattened share image", () => {
    const thumb = "https://cdn.example.com/cutout.webp"
    expect(
      productShareImage({ countryCode: "us", handle: "blue-dream", thumbnail: thumb, metadata: cutoutMeta(thumb), origin: "https://shop.example.com" })
    ).toBe("https://shop.example.com/us/products/blue-dream/og-image")
  })

  it("keeps the product's own photo for an original (not cut-out) thumbnail", () => {
    expect(
      productShareImage({ countryCode: "us", handle: "x", thumbnail: "https://cdn.example.com/orig.jpg", metadata: {}, origin: "https://shop.example.com" })
    ).toBe("https://cdn.example.com/orig.jpg")
  })

  it("has no image when the product has no thumbnail", () => {
    expect(productShareImage({ countryCode: "us", handle: "x", thumbnail: null, metadata: null, origin: "https://shop.example.com" })).toBeNull()
  })

  it("ignores a cut-out record that does not describe the thumbnail in use", () => {
    expect(
      productShareImage({
        countryCode: "us",
        handle: "x",
        thumbnail: "https://cdn.example.com/new.webp",
        metadata: cutoutMeta("https://cdn.example.com/old.webp"),
        origin: "https://shop.example.com",
      })
    ).toBe("https://cdn.example.com/new.webp")
  })
})
