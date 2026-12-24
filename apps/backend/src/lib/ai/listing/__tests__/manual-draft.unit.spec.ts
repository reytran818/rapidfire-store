import { ManualDraftSchema } from "../../../../api/admin/listing-assistant/validators"
import { checkDraftIdentity, manualWriterFacts } from "../../../../workflows/listing/create-draft-product"
import { buildCreateProduct } from "../apply"
import { matchRoute, requiredPermissions } from "../../../staff/route-policy"
import { roleCan } from "../../../staff/roles"

const sizes = { unit: "oz" as const, inventory_mode: "shared" as const, denominations: [0.125, 0.25], net_weight: null, net_weight_unit: null, pack_size: null }
const base = { title: "Blue Dream", handle: "blue-dream", brand_slug: "acme", category_id: "pcat_flower", sizes, acknowledge_duplicates: false }
const vocab = { categories: [{ id: "pcat_flower" }] }
const catalog = [{ id: "p1", title: "Other Thing", handle: "other-thing", status: "published", thumbnail: null, brands: ["acme"] }]

describe("manual draft: no AI key needed", () => {
  it("accepts a clean title, handle and sizes and returns the cleaned values", () => {
    expect(checkDraftIdentity({ ...base, title: "  Blue   Dream " }, vocab, catalog)).toEqual({ title: "Blue Dream", handle: "blue-dream", denominations: [0.125, 0.25] })
  })
  it("rejects shared packs of 3 and 4 before draft creation, but accepts exact multiples and separate stock", () => {
    const packs = { ...sizes, unit: "unit" as const, denominations: [3, 4] }
    expect(() => checkDraftIdentity({ ...base, sizes: packs }, vocab, catalog)).toThrow(/multiple.*smallest/i)
    expect(checkDraftIdentity({ ...base, sizes: { ...packs, denominations: [3, 6, 12] } }, vocab, catalog).denominations).toEqual([3, 6, 12])
    expect(checkDraftIdentity({ ...base, sizes: { ...packs, inventory_mode: "by_denomination" } }, vocab, catalog).denominations).toEqual([3, 4])
  })
  it("refuses a used handle, an unknown category, a non-slug handle and a bad size list", () => {
    expect(() => checkDraftIdentity({ ...base, handle: "other-thing" }, vocab, catalog)).toThrow(/already used/)
    expect(() => checkDraftIdentity({ ...base, category_id: "pcat_nope" }, vocab, catalog)).toThrow(/Unknown category/)
    expect(() => checkDraftIdentity({ ...base, handle: "Blue Dream!" }, vocab, catalog)).toThrow(/handle/)
    expect(() => checkDraftIdentity({ ...base, sizes: { ...sizes, denominations: [] } }, vocab, catalog)).toThrow(/between 1 and 12/)
    expect(() => checkDraftIdentity({ ...base, sizes: { ...sizes, unit: "unit", denominations: [1.5] } }, vocab, catalog)).toThrow(/whole numbers/)
  })
  it("builds the shape core import cannot: Size option, denomination metadata, a shared pool, a strain profile, draft, no prices", () => {
    const facts = manualWriterFacts({ title: "Blue Dream", brand: "Acme", category: "Flower", tier_label: null, strain_type: "hybrid", sizes: ["1/8", "1/4"] })
    expect(facts.photos).toEqual([])
    const built = buildCreateProduct(
      { title: "Blue Dream", handle: "blue-dream", description: { text: "Flower.", drafted: "" }, subtitle: { text: "", drafted: "" }, category_id: "pcat_flower", brand_slug: "acme", strain_type: "hybrid", subcategory: null, tier: null, sizes, images: [] },
      { sales_channel_id: "sc_1", shipping_profile_id: "sp_1", now_iso: "2026-10-19T00:00:00.000Z" }
    )
    expect(built.product.status).toBe("draft")
    expect(built.product.options).toEqual([{ title: "Size", values: expect.any(Array) }])
    expect(built.product.variants.map((v) => v.metadata.denomination)).toEqual([0.125, 0.25])
    expect(built.product.variants.every((v) => v.prices.length === 0)).toBe(true)
    expect(built.stock.items.map((i) => i.sku)).toEqual(["blue-dream-pool"])
    expect(built.strain).toMatchObject({ brands: ["acme"], strain_type: "hybrid" })
    expect(built.strain).not.toHaveProperty("thc_percentage")
  })
  it("the body schema refuses status, prices and lab fields", () => {
    const ok = { ...base, description: "Flower.", subtitle: "", sizes, subcategory: null, tier: null, strain_type: null }
    delete (ok as Record<string, unknown>).acknowledge_duplicates
    expect(ManualDraftSchema.safeParse(ok).success).toBe(true)
    for (const extra of [{ status: "published" }, { prices: [] }, { thc_percentage: 20 }, { images: [] }]) {
      expect(ManualDraftSchema.safeParse({ ...ok, ...extra }).success).toBe(false)
    }
  })
  it("the catalog role may use the route; fulfilment may not", () => {
    const need = requiredPermissions(matchRoute("POST", "/admin/listing-assistant/drafts"), {})
    expect(need).toEqual(["listing.use"])
    expect(need.every((p) => roleCan("catalog", p))).toBe(true)
    expect(need.every((p) => roleCan("fulfilment", p))).toBe(false)
  })
})
