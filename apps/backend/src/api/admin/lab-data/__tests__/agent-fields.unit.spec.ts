import { GET } from "../products/route"
import { serializeProduct } from "../helpers"
import { loadProducts, loadProductStock, toProductRecord } from "../../../../workflows/lab-data/load-products"

jest.mock("../../../../workflows/lab-data/load-products", () => {
  const actual = jest.requireActual("../../../../workflows/lab-data/load-products")
  return { ...actual, loadProducts: jest.fn(), loadProductStock: jest.fn(async (_scope, products) => products) }
})

const raw = (id: string, strain: Record<string, unknown> | null, extra: Record<string, unknown> = {}) =>
  toProductRecord({
    id,
    handle: `${id}-handle`,
    title: `Product ${id}`,
    status: "published",
    categories: [{ id: "cat_1", name: "Flower", handle: "flower" }],
    variants: [{ sku: `${id}-sku` }],
    strain_profile: strain ? { id: `sp_${id}`, ...strain } : null,
    ...extra,
  }, "sloc_warehouse")

describe("serializeProduct agent fields", () => {
  it("exposes coa_backed false for a bare link and true with a link and a test date", () => {
    const bare = raw("a", { coa_url: "https://example.com/c.pdf", thc_percentage: 22 })
    expect(serializeProduct(bare).coa_backed).toBe(false)
    const full = raw("b", { coa_url: "https://example.com/c.pdf", lab_tested_at: new Date("2026-09-01"), thc_percentage: 22 })
    expect(serializeProduct(full).coa_backed).toBe(true)
  })

  it("is false for a link and a test date once staff hand-edited or bulk-imported the numbers", () => {
    for (const data_source of ["manual", "bulk_upload"]) {
      const edited = raw("g", { data_source, coa_url: "https://example.com/c.pdf", lab_tested_at: new Date("2026-09-01"), thc_percentage: 25 })
      expect(serializeProduct(edited).coa_backed).toBe(false)
    }
  })

  it("is true for coa_ai data, with or without a public link", () => {
    expect(serializeProduct(raw("c", { data_source: "coa_ai", thc_percentage: 20 })).coa_backed).toBe(true)
  })

  it("is true when a certificate reading was applied and the numbers were not hand-edited since", () => {
    const product = raw("d", { data_source: null, thc_percentage: 20 })
    expect(serializeProduct(product).coa_backed).toBe(false)
    expect(serializeProduct(product, { appliedCoa: new Set(["d"]) }).coa_backed).toBe(true)
  })

  it("is false when staff hand-edited or bulk-imported the numbers after a reading was applied", () => {
    for (const data_source of ["manual", "bulk_upload"]) {
      const product = raw("d", { data_source, thc_percentage: 25 })
      expect(serializeProduct(product, { appliedCoa: new Set(["d"]) }).coa_backed).toBe(false)
    }
  })

  it("flags the old import's zero as placeholder_potency", () => {
    const placeholder = serializeProduct(raw("e", { thc_percentage: 0 }))
    expect(placeholder.placeholder_potency).toBe(true)
    expect(placeholder.lab.thc_percentage).toBe(0)
    expect(serializeProduct(raw("f", { thc_percentage: 0, data_source: "manual" })).placeholder_potency).toBe(false)
    expect(serializeProduct(raw("g", null)).placeholder_potency).toBe(false)
  })

  it("always sends effects_source, defaulting to staff, with the storefront note only for AI", () => {
    const none = serializeProduct(raw("h", null))
    expect(none.lab_meta.effects_source).toBe("staff")
    expect(none.effects_note).toBeNull()
    const staff = serializeProduct(raw("i", { effects: ["relaxed"] }))
    expect(staff.lab_meta.effects_source).toBe("staff")
    const ai = serializeProduct(raw("j", { effects: ["relaxed"], effects_source: "ai_suggested" }))
    expect(ai.lab_meta.effects_source).toBe("ai_suggested")
    expect(ai.effects_note).toBe("Typical for this strain type. Not lab tested.")
  })
})

describe("GET /admin/lab-data/products", () => {
  const strainService = (applied: string[] = []) => ({
    listCoaExtractions: jest.fn(async () => applied.map((id) => ({ applied_product_id: id }))),
  })
  const scope = (applied: string[] = []) => ({ resolve: () => strainService(applied) })
  const call = async (query: Record<string, unknown>, applied: string[] = []) => {
    const json = jest.fn()
    await GET({ query, scope: scope(applied) } as never, { json } as never)
    return json.mock.calls[0][0]
  }

  beforeEach(() => {
    ;(loadProducts as jest.Mock).mockReset()
  })

  it("passes ?handle= to the loader so only that product is read", async () => {
    ;(loadProducts as jest.Mock).mockResolvedValue([raw("a", { thc_percentage: 0 })])
    const body = await call({ handle: "a-handle" })
    expect(loadProducts).toHaveBeenCalledWith(expect.anything(), undefined, { inventory: false, handle: "a-handle" })
    expect(body.products).toHaveLength(1)
    expect(body.products[0].placeholder_potency).toBe(true)
  })

  it("rejects a malformed handle", async () => {
    await expect(call({ handle: "a b/../c" })).rejects.toThrow(/handle/)
    expect(loadProducts).not.toHaveBeenCalled()
  })

  it("serialises only the requested page but summarises the whole catalog", async () => {
    const products = Array.from({ length: 6 }, (_, i) => raw(`p${i}`, { thc_percentage: 20, data_source: i === 3 ? "manual" : null }))
    ;(loadProducts as jest.Mock).mockResolvedValue(products)
    const body = await call({ limit: 2, offset: 2 }, ["p2"])
    expect(body.products.map((p: { product_id: string }) => p.product_id)).toEqual(["p2", "p3"])
    expect(body.products[0].coa_backed).toBe(true)
    expect(body.products[1].coa_backed).toBe(false)
    expect(loadProductStock).toHaveBeenLastCalledWith(expect.anything(), products.slice(2, 4))
    expect(body.count).toBe(6)
    expect(body.summary.total).toBe(6)
  })

  it("summary counts published products by default; ?status= filters the list and the summary", async () => {
    ;(loadProducts as jest.Mock).mockResolvedValue([
      raw("pub", { thc_percentage: 20 }),
      raw("dra", { thc_percentage: 20 }, { status: "draft" }),
      raw("arc", null, { status: "rejected" }),
    ])
    const dflt = await call({})
    expect(dflt.summary.total).toBe(1)
    expect(dflt.summary_status).toBe("published")
    expect(dflt.count).toBe(3) // the list itself is unfiltered unless a status is asked for
    const drafts = await call({ status: "draft" })
    expect(drafts.summary_status).toBe("draft")
    expect(drafts.summary.total).toBe(1)
    expect(drafts.products.map((p: { product_id: string }) => p.product_id)).toEqual(["dra"])
    const all = await call({ status: "all" })
    expect(all.summary.total).toBe(3)
    await expect(call({ status: "bogus" })).rejects.toThrow(/status/)
  })

  it("missing_coa counts a link-only certificate, hand-typed numbers and unproven data; not coa_ai or applied readings", async () => {
    ;(loadProducts as jest.Mock).mockResolvedValue([
      raw("linkonly", { coa_url: "https://example.com/c.pdf", thc_percentage: 20 }),
      raw("manual", { data_source: "manual", coa_url: "https://example.com/c.pdf", lab_tested_at: new Date("2026-09-01"), thc_percentage: 20 }),
      raw("ai", { data_source: "coa_ai", thc_percentage: 20 }),
      raw("applied", { thc_percentage: 20 }),
    ])
    const body = await call({}, ["applied"])
    expect(body.summary.missing_coa).toBe(2)
    const missing = await call({ missing: "coa" }, ["applied"])
    expect(missing.products.map((p: { product_id: string }) => p.product_id).sort()).toEqual(["linkonly", "manual"])
  })

  it("AI-suggested feelings are reported separately and are not counted as effects", async () => {
    ;(loadProducts as jest.Mock).mockResolvedValue([
      raw("staff", { effects: ["relaxed"] }),
      raw("ai", { effects: ["relaxed"], effects_source: "ai_suggested" }),
    ])
    const body = await call({})
    expect(body.summary.missing_effects).toBe(1)
    expect(body.summary.ai_suggested_effects).toBe(1)
    const ai = body.products.find((p: { product_id: string }) => p.product_id === "ai")
    expect(ai.completeness).toMatchObject({ effects_ai_suggested: true, checks: { effects: false } })
  })

  it("filters by q before paging", async () => {
    ;(loadProducts as jest.Mock).mockResolvedValue([raw("alpha", null), raw("beta", null)])
    const body = await call({ q: "BETA" })
    expect(body.count).toBe(1)
    expect(body.products[0].product_id).toBe("beta")
  })
})

describe("order desk quote signals", () => {
  const certificates: Array<[string, Record<string, unknown>, boolean, boolean]> = [
    ["no certificate", {}, false, false],
    ["numbers alone", { thc_percentage: 20 }, false, false],
    ["bare link", { coa_url: "https://example.com/c.pdf", thc_percentage: 20 }, false, false],
    ["test date alone", { lab_tested_at: "2026-01-01", thc_percentage: 20 }, false, false],
    ["link and date without potency", { coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-01-01" }, false, false],
    ["placeholder zero", { thc_percentage: 0 }, false, false],
    ["reader without potency", { data_source: "coa_ai" }, false, false],
    ["applied reading without potency", {}, true, false],
    ["manual edit after reading", { data_source: "manual", thc_percentage: 20 }, true, false],
    ["bulk edit after reading", { data_source: "bulk_upload", thc_percentage: 20 }, true, false],
    ["reader with potency", { data_source: "coa_ai", thc_percentage: 20 }, false, true],
    ["applied reading with potency", { thc_percentage: 20 }, true, true],
    ["link and date with potency", { coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-01-01", thc_percentage: 20 }, false, true],
  ]
  const provenance: Array<[string, unknown]> = [
    ["explicit staff", "staff"], ["AI", "ai_suggested"], ["missing", undefined],
    ["null", null], ["empty", ""], ["unknown", "unverified"],
  ]

  describe.each(certificates)("effects permission with %s", (_label, certificate, applied, backed) => {
    it.each(provenance)("requires certificate backing and explicit staff provenance: %s", (_sourceLabel, source) => {
      const product = raw("quote", { ...certificate, effects: ["relaxed"], effects_source: source })
      const result = serializeProduct(product, { appliedCoa: new Set(applied ? [product.id] : []) })
      expect(result.coa_backed).toBe(backed)
      expect(result.effects_ok_to_quote).toBe(backed && source === "staff")
    })
  })

  it.each([null, [], [""], ["  ", "\t"]])("requires a nonblank effect even with certified numbers and staff provenance: %j", (effects) => {
    expect(serializeProduct(raw("blank", { data_source: "coa_ai", thc_percentage: 20, effects_source: "staff", effects })).effects_ok_to_quote).toBe(false)
  })

  it("reports certificate age without treating feelings as certificate-backed", () => {
    const product = raw("aged", { effects: ["relaxed"], effects_source: "staff", lab_tested_at: new Date("2026-01-01"), data_source: "coa_ai", thc_percentage: 20 })
    const serialized = serializeProduct(product, { now: new Date("2026-01-11T12:00:00Z") })
    expect(serialized).toMatchObject({ coa_age_days: 10, effects_ok_to_quote: true })
    expect(serializeProduct(raw("ai", { effects: ["relaxed"], effects_source: "ai_suggested" }))).toMatchObject({ effects_ok_to_quote: false, effects_note: "Typical for this strain type. Not lab tested.", coa_age_days: null })
    expect(serializeProduct(raw("empty", null))).toMatchObject({ effects_ok_to_quote: false, coa_age_days: null })
  })
  it("does not publish a misleading negative age for a future certificate date", () => {
    expect(serializeProduct(raw("future", { lab_tested_at: new Date("2099-01-01") }), { now: new Date("2026-01-01") }).coa_age_days).toBeNull()
  })
})
