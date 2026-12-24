import { CreateDraftSchema, ApplySchema } from "../../../../api/admin/listing-assistant/validators"
import { buildCreateProduct, buildExistingUpdate } from "../apply"
import { buildDraft, buildWriterFacts, catalogNames, proposeProduct } from "../draft"
import { normaliseExtraction } from "../normalise"
import { cartExtraction, goodCopy, gummyExtraction, vocab } from "./fixtures"

// Package-label potency is a suggestion for staff, never lab data.

function draftFor(extraction = cartExtraction(), copy = goodCopy()) {
  const read = normaliseExtraction(extraction, extraction.photos.length || 1)
  const proposal = proposeProduct(read, vocab(), new Set())
  const facts = buildWriterFacts({ read, proposal, vocab: vocab() })
  return { read, proposal, facts, draft: buildDraft({ read, proposal, facts, copy, catalog_names: catalogNames(facts, vocab()) }) }
}

const LAB_FIELDS = [
  "thc_percentage",
  "cbd_percentage",
  "thc_mg_per_unit",
  "thc_mg_total",
  "cbd_mg_per_unit",
  "cbd_mg_total",
  "total_cannabinoids_percentage",
  "potency_unit",
  "lab_name",
  "lab_tested_at",
  "lab_batch_id",
  "coa_url",
  "data_source",
]

describe("package-label potency", () => {
  it("is offered only as an unverified package_label suggestion", () => {
    const { draft } = draftFor()
    expect(draft.lab_suggestions).toEqual([
      expect.objectContaining({
        field: "thc_percentage",
        value: 86.4,
        source: "package_label",
        verified: false,
      }),
    ])
    expect(draft.lab_suggestions[0].note).toMatch(/Not a lab result/)
    const gummy = draftFor(gummyExtraction(), { subtitle: "", description: "", alt_texts: [] }).draft
    expect(gummy.lab_suggestions.map((s) => s.field)).toEqual(["thc_mg_per_unit", "thc_mg_total"])
  })

  it("never reaches the copy writer (no potency, batch or dates in its facts)", () => {
    const { facts } = draftFor()
    const json = JSON.stringify(facts)
    expect(json).not.toMatch(/86\.4|THC|SB-0001|2026-09-01|09\/01\/2026/)
  })

  it("is cut from the copy if the model writes it anyway", () => {
    const copy = { ...goodCopy(), description: "Moon Melon is a vape cartridge from SampleBrand. The label shows 86.4% THC. Each cartridge holds 1 g." }
    const { draft } = draftFor(cartExtraction(), copy)
    expect(draft.description.text).not.toMatch(/86\.4|THC/)
    expect(draft.description.removed[0].sentence).toMatch(/86\.4% THC/)
  })

  it("cannot be sent to the create or apply routes (strict schemas)", () => {
    const base = {
      title: "Moon Melon",
      handle: "moon-melon",
      description: "x",
      subtitle: "y",
      category_id: null,
      brand_slug: null,
      strain_type: null,
      subcategory: null,
      tier: null,
      sizes: { unit: "unit", inventory_mode: "shared", denominations: [1], net_weight: null, net_weight_unit: null, pack_size: null },
      images: [],
    }
    expect(CreateDraftSchema.safeParse(base).success).toBe(true)
    for (const field of ["thc_percentage", "lab_data", "coa_url", "status", "prices"]) {
      expect(CreateDraftSchema.safeParse({ ...base, [field]: 86.4 }).success).toBe(false)
    }
    expect(ApplySchema.safeParse({ product_id: "p", description: null, subtitle: null, attributes: { thc_percentage: 86.4 } }).success).toBe(false)
    expect(ApplySchema.safeParse({ product_id: "p", description: null, subtitle: null, lab: { thc_percentage: 86.4 } }).success).toBe(false)
  })

  it("is never part of what gets written to a new or existing product", () => {
    const built = buildCreateProduct(
      {
        title: "Moon Melon",
        handle: "moon-melon",
        description: { text: "d", drafted: "d" },
        subtitle: { text: "s", drafted: "s" },
        category_id: null,
        brand_slug: "samplebrand",
        strain_type: "hybrid",
        subcategory: "cartridge",
        tier: null,
        sizes: { unit: "unit", inventory_mode: "shared", denominations: [1], net_weight: 1, net_weight_unit: "g", pack_size: null },
        images: [],
      },
      { sales_channel_id: "sc", shipping_profile_id: "sp", now_iso: "2026-10-11T00:00:00Z" }
    )
    for (const field of LAB_FIELDS) {
      expect(built.strain).not.toHaveProperty(field)
      expect(built.product.metadata).not.toHaveProperty(field)
    }
    const update = buildExistingUpdate(
      {
        id: "p1",
        title: "Moon Melon",
        handle: "moon-melon",
        description: null,
        subtitle: null,
        metadata: {},
        category: null,
        brand: null,
        brands: [],
        strain_type: null,
        subcategory: null,
        tier: null,
        size_labels: [],
        images: [],
      },
      { description: null, subtitle: null, overwrite_human_copy: false, attributes: { strain_type: "hybrid" }, add_images: [] },
      "2026-10-11T00:00:00Z"
    )
    expect(Object.keys(update.strain ?? {})).toEqual(["strain_type"])
  })
})

describe("a label-derived title gets its own check (model path)", () => {
  const BAD = "Sleepy Relief Calming Gummies 100mg THC Best"

  it("withholds a failing title from the writer, keeps it out of the copy, and shows its violations", () => {
    const extraction = { ...gummyExtraction(), strain_name: { found: true, value: BAD, image: 1, confidence: 0.95 } }
    const copy = {
      ...goodCopy(),
      subtitle: "Gummy · 10 units",
      description: `${BAD} is a gummy from Example Edibles. It is listed under Edibles.`,
    }
    const { facts, draft } = draftFor(extraction, copy)
    expect(facts.title).toBeNull()
    expect(draft.description.text).not.toMatch(/Sleepy|Relief|Calming|100|Best/i)
    expect(draft.description.removed.length).toBeGreaterThan(0)
    expect(draft.title_violations.some((v) => v.severity === "block")).toBe(true)
  })

  it("keeps a clean label title, masked once", () => {
    const { facts, draft } = draftFor()
    expect(facts.title).toBe("Moon Melon")
    expect(draft.title_violations).toEqual([])
    expect(draft.description.text).toMatch(/^Moon Melon is a cartridge from SampleBrand/)
  })
})
