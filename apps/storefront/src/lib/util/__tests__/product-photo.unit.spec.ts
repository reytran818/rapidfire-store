import { productPhotoSize } from "../product-photo"

const metadata = {
  product_photo_dimensions: [
      {
        url: "https://example.com/cutout.webp",
        width: 370,
        height: 420,
      },
    ],
}

// Catches using stale dimensions for the original after revert, or stretching a small cut-out.
it("uses only the current image's recorded natural dimensions", () => {
  expect(productPhotoSize("https://example.com/cutout.webp", metadata)).toEqual(
    { width: 370, height: 420 },
  )
  expect(
    productPhotoSize("https://example.com/original.webp", metadata),
  ).toBeNull()
})
it("ignores missing and invalid dimensions", () => {
  expect(productPhotoSize("x", null)).toBeNull()
  for (const width of [0, -1, Infinity, "370"]) {
    expect(
      productPhotoSize("x", {
        product_photo_dimensions: [{ url: "x", width, height: 420 }],
      }),
    ).toBeNull()
  }
})
