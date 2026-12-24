import { buildSnapshot } from "../catalog"
import { buildDoc, brandLabel, type RawProduct, realThc, tierLabel } from "../index-build"
import { sizeKeyFromVariantTitle } from "../sizes"
import { fixtureSnapshot, lightRows, PRODUCTS } from "./fixtures"

const raw = (over: Partial<RawProduct> = {}): RawProduct => ({
  id: "prod_1",
  handle: "aa-alien-og",
  title: "Alien OG",
  subtitle: "Indica flower · 7 g to 2 oz",
  description: "Alien OG is an indica-listed flower in the AA tier, 10 mg per piece.",
  thumbnail: null,
  created_at: "2026-10-01T00:00:00Z",
  product_type: null,
  sales_channel_ids: ["sc_1"],
  category_handles: ["flower"],
  category_names: ["Flower"],
  strain_type: "indica-leaning",
  lineage: "Lemon Fuel OG x Gelato 41",
  tier: "aa",
  subcategory: null,
  brands: ["710-labs"],
  effects: [],
  terpenes: [],
  flavor_notes: [],
  thc_percentage: 0,
  lab_certified: false,
  thc_mg_per_unit: null,
  thc_mg_total: null,
  coa_url: null,
  lab_tested_at: null,
  data_source: null,
  potency_unit: null,
  featured: false,
  on_sale: false,
  rating: 0,
  popularity: "3",
  price_from: "30",
  price_to: "400",
  in_stock: true,
  size_titles: ["0.125oz", "0.25oz", "1oz", "2 units"],
  ...over,
})

describe("buildDoc", () => {
  it("folds sizes to grams and indexes the words people use for them", () => {
    const doc = buildDoc(raw())
    expect(doc.size_keys).toEqual(["3.5g", "7g", "28g"])
    expect(doc.meta_text).toContain("eighth")
    expect(doc.meta_text).toContain("zip")
    expect(doc.meta_text).toContain("quarter")
  })

  it("normalises strain, brand, tier and the text fields", () => {
    const doc = buildDoc(raw())
    expect(doc.strain_type).toBe("indica")
    expect(doc.brand).toBe("710 Labs")
    expect(doc.brand_slugs).toEqual(["710-labs"])
    expect(doc.tier).toBe("aa")
    expect(doc.title_norm).toBe("alien og")
    expect(doc.name_text).toContain("lemon fuel og x gelato 41")
    expect(doc.name_text).toContain("flower")
    expect(doc.d_text).toContain("10mg per piece")
    expect(doc.popularity).toBe(3)
    expect(doc.price_from).toBe(30)
    expect(doc.in_stock).toBe(true)
  })

  it("does not count the importer's zero as THC data, but counts a real one", () => {
    expect(buildDoc(raw()).thc).toBeNull()
    expect(realThc(raw({ thc_percentage: 0, coa_url: "https://x/coa.pdf", lab_certified: true }))).toBe(0)
    expect(realThc(raw({ thc_percentage: 24.5, data_source: "manual", lab_certified: true }))).toBe(24.5)
    // mg products are not comparable with percent
    expect(realThc(raw({ thc_percentage: 10, potency_unit: "mg", data_source: "manual", lab_certified: true }))).toBeNull()
  })

  it("uses THC for search only when a certificate stands behind it (lab_certified)", () => {
    expect(realThc(raw({ thc_percentage: 24.5, data_source: "manual" }))).toBeNull()
    expect(realThc(raw({ thc_percentage: 24.5, data_source: "coa_ai", lab_certified: false }))).toBeNull()
    expect(buildDoc(raw({ thc_percentage: 24.5, data_source: "coa_ai", lab_certified: true })).thc).toBe(24.5)
  })

  it("indexes terpenes only when a certificate stands behind the lab data", () => {
    expect(buildDoc(raw({ terpenes: ["myrcene"], lab_certified: false })).d_text).not.toContain("myrcene")
    expect(buildDoc(raw({ terpenes: ["myrcene"], data_source: "manual" })).d_text).not.toContain("myrcene")
    expect(buildDoc(raw({ terpenes: ["myrcene"], lab_certified: true })).d_text).toContain("myrcene")
  })

  it("screens flavour notes the way the store view does before indexing them", () => {
    const doc = buildDoc(raw({ flavor_notes: ["Helps with anxiety.", "Earthy and woody."] }))
    expect(doc.d_text).not.toContain("anxiety")
    expect(doc.d_text).toContain("Earthy and woody.")
  })

  it("labels brands and tiers", () => {
    expect(brandLabel("cbx")).toBe("CBX")
    expect(brandLabel("raw-garden")).toBe("Raw Garden")
    expect(tierLabel("aaa")).toBe("AAA")
    expect(tierLabel("fresh-frozen")).toBe("Fresh Frozen")
  })

  it("reads size keys from variant titles", () => {
    expect(sizeKeyFromVariantTitle("0.125oz")).toBe("3.5g")
    expect(sizeKeyFromVariantTitle("1g")).toBe("1g")
    expect(sizeKeyFromVariantTitle("3 units")).toBeNull()
    expect(sizeKeyFromVariantTitle("10-pack (5mg each)")).toBeNull()
  })
})

describe("buildSnapshot", () => {
  it("builds the vocabulary from the live catalog", () => {
    const { vocab, suggest } = fixtureSnapshot()
    expect(vocab.categories.map((c) => c.handle).sort()).toEqual(["edibles", "extracts", "flower", "pre-rolls", "vapes"])
    expect(vocab.brands.find((b) => b.slug === "710-labs")?.name).toBe("710 Labs")
    expect(vocab.subcategories.map((s) => s.value)).toEqual(expect.arrayContaining(["gummy", "pod", "live-rosin"]))
    expect(vocab.sizes.map((s) => s.key)).toEqual(["3.5g", "7g", "14g", "28g"])
    expect(vocab.price).toEqual({ min: 20, max: 70 })
    expect(vocab.potency).toEqual({ with_data: 0, total: 10 })
    expect(vocab.words.has("wedding")).toBe(true)
    expect(suggest).toHaveLength(10)
  })

  it("keeps the vocabulary version stable through stock and price changes, and changes it for a new value", () => {
    const a = buildSnapshot(lightRows()).vocab.version
    const moved = lightRows(PRODUCTS.map((p) => ({ ...p, price: (p.price ?? 10) + 1, in_stock: !p.in_stock })))
    expect(buildSnapshot(moved).vocab.version).toBe(a)
    const extra = lightRows([...PRODUCTS, { id: "x", title: "X", brand: "New", brandSlug: "new-brand", category: "flower", categoryName: "Flower" }])
    expect(buildSnapshot(extra).vocab.version).not.toBe(a)
  })
})

describe("newest sort date", () => {
  it("uses the server-stamped publish date, not the row creation date", () => {
    const doc = buildDoc(raw({ created_at: "2026-01-01T00:00:00Z", published_at: "2026-10-10T00:00:00Z" }))
    expect(doc.product_created_at).toBe("2026-10-10T00:00:00.000Z")
  })
  it("falls back to the creation date when no stamp exists or it is not a date", () => {
    expect(buildDoc(raw({ created_at: "2026-01-01T00:00:00Z" })).product_created_at).toBe("2026-01-01T00:00:00.000Z")
    expect(buildDoc(raw({ created_at: "2026-01-01T00:00:00Z", published_at: "soon" })).product_created_at).toBe("2026-01-01T00:00:00.000Z")
  })
})
