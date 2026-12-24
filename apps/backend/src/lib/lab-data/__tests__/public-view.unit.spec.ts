import { LAB_NUMBER_FIELDS, publicLabBody, publicLabView, screenFreeText } from "../public-view"

const certified = {
  id: "sp_1",
  strain_type: "hybrid",
  lab_certified: true,
  thc_percentage: 22.5,
  cbd_percentage: 0.1,
  total_cannabinoids_percentage: 25,
  potency_unit: "percent",
  thc_mg_total: null,
  terpenes: ["myrcene", "limonene"],
  lab_name: "Example Lab",
  lab_tested_at: "2026-09-01T00:00:00.000Z",
  coa_url: "https://lab.example.com/coa/1.pdf",
  effects: ["relaxed"],
  potency_profile: "Earthy and woody.",
  consumption: null,
  flavor_notes: ["citrus"],
}

describe("publicLabView", () => {
  it("keeps the lab numbers when a real certificate stands behind them", () => {
    const view = publicLabView(certified) as Record<string, unknown>
    expect(view.thc_percentage).toBe(22.5)
    expect(view.terpenes).toEqual(["myrcene", "limonene"])
    expect(view.lab_name).toBe("Example Lab")
    expect(view.lab_certified).toBe(true)
  })

  it("removes every lab number, terpene and certificate detail when the product is not certified", () => {
    const view = publicLabView({ ...certified, lab_certified: false }) as Record<string, unknown>
    for (const field of LAB_NUMBER_FIELDS) {
      expect([field, view[field]]).toEqual([field, Array.isArray(view[field]) ? [] : null])
    }
    expect(view.thc_percentage).toBeNull()
    expect(view.cbd_percentage).toBeNull()
    expect(view.total_cannabinoids_percentage).toBeNull()
    expect(view.potency_unit).toBeNull()
    expect(view.terpenes).toEqual([])
    expect(view.lab_name).toBeNull()
    expect(view.lab_tested_at).toBeNull()
    expect(view.coa_url).toBeNull()
    expect(view.lab_certified).toBe(false)
  })

  it("treats a missing lab_certified as not certified", () => {
    const { lab_certified: _omit, ...rest } = certified
    void _omit
    expect((publicLabView(rest) as Record<string, unknown>).thc_percentage).toBeNull()
  })

  it("never touches feelings, which have their own provenance rules", () => {
    expect((publicLabView({ ...certified, lab_certified: false }) as Record<string, unknown>).effects).toEqual(["relaxed"])
  })

  it("passes a product without a profile through as null", () => {
    expect(publicLabView(null)).toBeNull()
  })
})

describe("screenFreeText", () => {
  it("keeps plain, neutral text", () => {
    expect(screenFreeText("Earthy and woody.")).toBe("Earthy and woody.")
  })

  it("drops text with a health, effect or youth-appeal claim", () => {
    expect(screenFreeText("Helps with anxiety.")).toBeNull()
    expect(screenFreeText("A candy-flavoured treat.")).toBeNull()
  })

  it("drops text that states a number the catalog does not hold", () => {
    expect(screenFreeText("Contains 22% THC.")).toBeNull()
  })

  it("treats empty text as nothing to show", () => {
    expect(screenFreeText("   ")).toBeNull()
    expect(screenFreeText(null)).toBeNull()
  })
})

describe("publicLabBody", () => {
  it("applies the lab view to every product of a store product response", () => {
    const body = {
      products: [
        { id: "prod_1", handle: "a", strain_profile: { lab_certified: false, thc_percentage: 30 } },
        { id: "prod_2", handle: "b", strain_profile: { lab_certified: true, thc_percentage: 18 } },
        { id: "prod_3", handle: "c", strain_profile: null },
      ],
      count: 3,
    }
    const out = publicLabBody(body) as typeof body & { products: Array<{ strain_profile: Record<string, unknown> | null }> }
    expect(out.products[0].strain_profile?.thc_percentage).toBeNull()
    expect(out.products[1].strain_profile?.thc_percentage).toBe(18)
    expect(out.products[2].strain_profile).toBeNull()
    expect(out.count).toBe(3)
  })

  it("applies the lab view to a single product response", () => {
    const out = publicLabBody({ product: { id: "prod_1", strain_profile: { lab_certified: false, thc_percentage: 30 } } }) as {
      product: { strain_profile: Record<string, unknown> }
    }
    expect(out.product.strain_profile.thc_percentage).toBeNull()
  })

  it("leaves a body without products alone", () => {
    expect(publicLabBody({ message: "nothing here" })).toEqual({ message: "nothing here" })
    expect(publicLabBody(null)).toBeNull()
  })
})
