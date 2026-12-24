import { hidePrivatePhotos, publicPhotoResponse } from "../studio-photo-public"

it.each(["products", "product", "cart", "order", "hits", "recommendations"])("removes legacy rollback data at every nesting depth in %s responses", (surface) => {
  const privateState = { entries: [{ original_url: "https://example.com/original.webp", source_sha256: "secret-hash", file_id: "private-file" }] }
  const data = { [surface]: [{ items: [{ product: { metadata: { other: "kept", product_photos: privateState, product_photo_dimensions: [{ url: "/current.png", width: 32, height: 32, source_sha256: "secret-hash" }] }, images: [{ metadata: { alt: "Jar", product_photos: privateState } }] } }] }] }
  const result = hidePrivatePhotos(data)
  expect(JSON.stringify(result)).not.toMatch(/original.webp|secret-hash|private-file|product_photos/)
  expect(JSON.stringify(result)).toContain('"other":"kept"')
  expect(JSON.stringify(result)).toContain('"alt":"Jar"')
  expect(JSON.stringify(data)).toContain("private-file")
})
it("installs the projection on the JSON response before passing control to a route", () => {
  const json = jest.fn()
  const res = { json } as never
  const next = jest.fn()
  publicPhotoResponse({} as never, res, next)
  expect(next).toHaveBeenCalledTimes(1)
  ;(res as { json: (value: unknown) => void }).json({ product: { metadata: { product_photos: { file_id: "private" } } } })
  expect(json).toHaveBeenCalledWith({ product: { metadata: {} } })
})
it("preserves JSON serialization of money and dates and sanitizes records returned by toJSON", () => {
  class Amount {
    internal = "not a public amount"
    toJSON() { return 1299 }
  }
  class Record {
    toJSON() { return { metadata: { product_photos: { file_id: "private" }, other: "kept" } } }
  }
  const result = hidePrivatePhotos({ amount: new Amount(), date: new Date("2026-10-12T00:00:00Z"), record: new Record() })
  expect(result).toEqual({ amount: 1299, date: "2026-10-12T00:00:00.000Z", record: { metadata: { other: "kept" } } })
  expect(hidePrivatePhotos(undefined)).toBeUndefined()
})
it("removes the category hero provenance (previous address, digests) from every store response", () => {
  const provenance = { version: 1, previous: "http://localhost:9100/static/legacy/uploads/a.webp", source_sha256: "secret-hash" }
  const data = { product_categories: [{ metadata: { hero_image: "https://demo.example.com/demo-api/images/x.webp", brands: ["kept"], hero_image_demo_store: provenance } }], product: { categories: [{ metadata: { hero_image_demo_store: provenance } }] } }
  const text = JSON.stringify(hidePrivatePhotos(data))
  expect(text).not.toMatch(/hero_image_demo_store|localhost|secret-hash/)
  expect(text).toContain('"hero_image":"https://demo.example.com/demo-api/images/x.webp"')
  expect(text).toContain('"brands":["kept"]')
})
