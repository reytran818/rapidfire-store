import type { CatalogVocab } from "../catalog"
import type { ListingCopy, ListingExtraction } from "../schema"

// Made-up packaging readings for tests. Brands and names are invented.

export const NOW = new Date("2026-10-11T12:00:00Z")

export const text = (value: string, image = 1, confidence = 0.97) => ({ found: true, value, image, confidence })
export const notFound = () => ({ found: false, value: "", image: 0, confidence: 0 })
const noDate = () => ({ found: false, value_as_printed: "", iso_date: "", image: 0, confidence: 0 })

export function emptyExtraction(): ListingExtraction {
  return {
    is_cannabis_product_packaging: true,
    multiple_products: false,
    photos: [],
    brand: notFound(),
    product_name: notFound(),
    strain_name: notFound(),
    product_type_as_printed: notFound(),
    format: "unknown",
    format_confidence: 0,
    net_weight: { found: false, value_as_printed: "", unit_as_printed: "", text_as_printed: "", image: 0, confidence: 0 },
    unit_count: { found: false, value_as_printed: "", text_as_printed: "", image: 0, confidence: 0 },
    strain_type: { value: "not_printed", as_printed: "", image: 0, confidence: 0 },
    potency_as_printed: [],
    batch_or_lot: notFound(),
    packaged_on: noDate(),
    test_date: noDate(),
    flavour: notFound(),
    universal_symbol: { status: "not_visible", image: 0 },
    government_warning: { status: "not_visible", image: 0 },
    packaging_concerns: [],
    notes: "",
  }
}

/** A 1 g vape cartridge from an existing brand, front + back photos. */
export function cartExtraction(): ListingExtraction {
  return {
    ...emptyExtraction(),
    photos: [
      { image: 1, view: "front", label_legibility: "clear", visible_description: "Front of a black cartridge box with a white label" },
      { image: 2, view: "back", label_legibility: "partly_legible", visible_description: "Back of the same box showing the label panel" },
    ],
    brand: text("SAMPLEBRAND"),
    product_name: text("SAMPLEBRAND Cured Resin Cart Moon Melon"),
    strain_name: text("MOON MELON"),
    product_type_as_printed: text("Cured Resin Cartridge"),
    format: "vape_cartridge",
    format_confidence: 0.95,
    net_weight: { found: true, value_as_printed: "1", unit_as_printed: "g", text_as_printed: "Net Wt. 1g", image: 2, confidence: 0.96 },
    strain_type: { value: "hybrid", as_printed: "Hybrid", image: 1, confidence: 0.93 },
    potency_as_printed: [
      {
        analyte: "total_thc",
        label_as_printed: "Total THC",
        value_as_printed: "86.4",
        unit_as_printed: "%",
        basis: "percent",
        image: 2,
        confidence: 0.9,
      },
    ],
    batch_or_lot: text("SB-0001", 2, 0.88),
    packaged_on: { found: true, value_as_printed: "09/01/2026", iso_date: "2026-09-01", image: 2, confidence: 0.9 },
    universal_symbol: { status: "visible", image: 2 },
    government_warning: { status: "visible", image: 2 },
  }
}

export function flowerExtraction(): ListingExtraction {
  return {
    ...emptyExtraction(),
    photos: [{ image: 1, view: "front", label_legibility: "clear", visible_description: "A glass jar with a printed label" }],
    brand: text("Hilltop Testers"),
    strain_name: text("Quiet Meadow"),
    format: "flower",
    format_confidence: 0.96,
    net_weight: { found: true, value_as_printed: "3.5", unit_as_printed: "g", text_as_printed: "3.5g (1/8 oz)", image: 1, confidence: 0.97 },
    strain_type: { value: "indica", as_printed: "INDICA", image: 1, confidence: 0.95 },
  }
}

export function gummyExtraction(): ListingExtraction {
  return {
    ...emptyExtraction(),
    photos: [{ image: 1, view: "front", label_legibility: "clear", visible_description: "A resealable pouch" }],
    brand: text("Example Edibles"),
    product_name: text("Example Edibles Gummies Night Berry"),
    strain_name: text("Night Berry"),
    format: "edible_gummy",
    format_confidence: 0.94,
    // A label's "100mg" is THC, not a weight.
    net_weight: { found: true, value_as_printed: "100", unit_as_printed: "mg", text_as_printed: "100mg THC", image: 1, confidence: 0.9 },
    unit_count: { found: true, value_as_printed: "10", text_as_printed: "10 pieces", image: 1, confidence: 0.95 },
    potency_as_printed: [
      { analyte: "thc", label_as_printed: "THC", value_as_printed: "10", unit_as_printed: "mg", basis: "mg_per_unit", image: 1, confidence: 0.92 },
      { analyte: "thc", label_as_printed: "THC", value_as_printed: "100", unit_as_printed: "mg", basis: "mg_per_package", image: 1, confidence: 0.92 },
    ],
    packaging_concerns: [{ kind: "candy_lookalike", description: "Gummies shown in bright colours like candy", image: 1 }],
    universal_symbol: { status: "unclear", image: 1 },
    government_warning: { status: "not_visible", image: 0 },
  }
}

export function vocab(): CatalogVocab {
  return {
    categories: [
      { id: "pcat_flower", handle: "flower", name: "Flower", subcategories: [{ slug: "smalls", name: "Smalls" }], tiers: [{ slug: "aaa", name: "AAA" }] },
      {
        id: "pcat_vapes",
        handle: "vapes",
        name: "Vapes",
        subcategories: [
          { slug: "cartridge", name: "Cartridge" },
          { slug: "disposable", name: "Disposable" },
          { slug: "pod", name: "Pod" },
        ],
        tiers: [
          { slug: "cured-resin", name: "Cured Resin" },
          { slug: "distillate", name: "Distillate" },
        ],
      },
      { id: "pcat_edibles", handle: "edibles", name: "Edibles", subcategories: [{ slug: "gummy", name: "Gummy" }], tiers: [] },
      {
        id: "pcat_extracts",
        handle: "extracts",
        name: "Extracts",
        subcategories: [
          { slug: "badder", name: "Badder" },
          { slug: "hte-badder", name: "HTE Badder" },
        ],
        tiers: [],
      },
      {
        id: "pcat_prerolls",
        handle: "pre-rolls",
        name: "Pre-Rolls",
        subcategories: [
          { slug: "single-pack", name: "Single Pack" },
          { slug: "multi-pack", name: "Multi Pack" },
        ],
        tiers: [{ slug: "infused", name: "Infused" }],
      },
    ],
    brands: [
      { slug: "samplebrand", name: "SampleBrand" },
      { slug: "example-edibles", name: "Example Edibles" },
    ],
  }
}

export function goodCopy(): ListingCopy {
  return {
    subtitle: "Hybrid vape cartridge · 1 g",
    description:
      "Moon Melon is a cartridge from SampleBrand, listed as a hybrid. The store lists it under Vapes in the Cured Resin tier. Each cartridge holds 1 g and fits the brand's own hardware line as listed.",
    alt_texts: [
      { image: 1, alt_text: "Front of the Moon Melon cartridge box by SampleBrand" },
      { image: 2, alt_text: "Back of the Moon Melon cartridge box showing the label" },
    ],
  }
}
