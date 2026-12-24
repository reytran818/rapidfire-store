import { describeImages, planAltUpdates, type ImageRow } from "../alt-text"
import { evaluateCatalogHealth, type HealthProduct } from "../evaluate"
import { photoStatus } from "../rules"
import { prepareImageAlts } from "../../../workflows/catalog-health/set-image-alt"
import { matchRoute, requiredPermissions } from "../../staff/route-policy"
import { roleCan } from "../../staff/roles"

jest.mock("../../../workflows/listing/shared", () => ({
  ...jest.requireActual("../../../workflows/listing/shared"),
  loadCatalog: jest.fn(async () => ({ vocab: { categories: [], brands: [], tiers: [] }, products: [] })),
}))

const img = (id: string, metadata: Record<string, unknown> | null = null): ImageRow => ({ id, url: `https://example.com/${id}.webp`, metadata })

describe("planAltUpdates", () => {
  it("writes alt, alt_source staff and a hash, keeping other metadata", () => {
    const [u] = planAltUpdates([img("a", { keep: 1 })], [{ id: "a", alt: "  A jar   of dried flower  " }])
    expect(u.metadata).toMatchObject({ keep: 1, alt: "A jar of dried flower", alt_source: "staff" })
    expect(typeof u.metadata.alt_hash).toBe("string")
  })
  it("leaves an unchanged alt out and clears an emptied one with its provenance", () => {
    expect(planAltUpdates([img("a", { alt: "Same" })], [{ id: "a", alt: "Same" }])).toEqual([])
    const [u] = planAltUpdates([img("a", { alt: "Old", alt_source: "staff", alt_hash: "h", keep: 1 })], [{ id: "a", alt: null }])
    expect(u.metadata).toEqual({ keep: 1 })
    expect(u.after).toBeNull()
  })
  it("refuses a photo that is not on the product, a repeat and an over-long text", () => {
    expect(() => planAltUpdates([img("a")], [{ id: "zzz", alt: "x" }])).toThrow(/not on this product/)
    expect(() => planAltUpdates([img("a")], [{ id: "a", alt: "x" }, { id: "a", alt: "y" }])).toThrow(/twice/)
    expect(() => planAltUpdates([img("a")], [{ id: "a", alt: "x".repeat(301) }])).toThrow(/300/)
  })
  it("clears image_missing_alt in the health report and the photo step (the flag can be worked down by hand)", () => {
    const images = [img("a"), img("b")]
    const apply = (rows: ImageRow[]) => rows.map((r) => ({ ...r, metadata: planAltUpdates(rows, [{ id: r.id, alt: `Photo ${r.id}` }])[0]?.metadata ?? r.metadata }))
    const health = (rows: ImageRow[]): HealthProduct => ({
      id: "p", handle: "p", title: "P", status: "published", thumbnail: "https://example.com/a.webp",
      images: describeImages(rows).map((d) => ({ url: d.url, alt: d.alt })), brand: "acme", category_count: 1, variants: [{ id: "v", title: "1", usd_price: 5, stock: "ok" }],
      lab_applicable: false, coa_backed: false, effects_ai_suggested: false, has_description: true, in_sales_channel: true,
    })
    expect(evaluateCatalogHealth([health(images)]).items[0].flags).toContain("image_missing_alt")
    const fixed = apply(images)
    expect(evaluateCatalogHealth([health(fixed)]).items).toEqual([])
    expect(photoStatus({ thumbnail: "https://example.com/a.webp", images: describeImages(fixed) }).done).toBe(true)
  })
})

describe("prepareImageAlts compliance", () => {
  const container: any = {
    resolve: () => ({
      retrieveProduct: async () => ({ title: "Blue Dream" }),
      listProductImages: async () => [img("a")],
    }),
  }
  it("accepts a plain description of the photo", async () => {
    const updates = await prepareImageAlts(container, { product_id: "p", images: [{ id: "a", alt: "A glass jar of dried flower on a white table" }], acknowledge_flags: false })
    expect(updates).toHaveLength(1)
  })
  it("refuses alt text that makes a health or effect claim", async () => {
    await expect(prepareImageAlts(container, { product_id: "p", images: [{ id: "a", alt: "Flower that cures anxiety and helps you sleep" }], acknowledge_flags: false })).rejects.toThrow(/compliance/)
  })
})

describe("route policy", () => {
  const path = "/admin/catalog-health/products/prod_01ABCDEFGHJKMNPQRS/image-alt"
  it("the catalog role edits alt text; fulfilment and support do not; reading needs catalog.view", () => {
    const write = requiredPermissions(matchRoute("POST", path), {})
    expect(write).toEqual(["catalog.edit"])
    expect(write.every((p) => roleCan("catalog", p))).toBe(true)
    for (const role of ["fulfilment", "support", "accountant", "desk", "marketing"]) expect(write.every((p) => roleCan(role, p))).toBe(false)
    expect(requiredPermissions(matchRoute("GET", path), undefined)).toEqual(["catalog.view"])
  })
})
