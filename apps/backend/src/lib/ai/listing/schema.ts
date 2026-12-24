import { z } from "@medusajs/framework/zod"

// Structured-output schemas for the listing assistant (Claude structured
// outputs, see the Claude API reference: output_config.format).
//
// Three calls, three schemas:
// 1. ListingExtractionSchema: photos of ONE product -> what is printed on the
//    packaging, each value as printed with the photo it is on and a
//    confidence, plus a neutral description of each photo (for alt text) and
//    what the packaging looks like (for compliance warnings to staff).
// 2. ListingCopySchema: the store's catalog facts (text only, no photos) ->
//    subtitle, description, alt text. The writer never sees the photos, so it
//    cannot describe anything that was not first extracted as a fact.
// 3. PhotoScanSchema: many small photos -> which photos show the same product
//    (bulk upload grouping).
//
// Same conventions as the COA reader (src/lib/ai/coa/schema.ts): the model
// transcribes, code converts. Absence is explicit (`found: false`, empty
// strings, image 0, confidence 0) instead of nullable, which keeps the
// schema free of union types; normalise.ts turns it into null.

const image = z
  .number()
  .int()
  .describe("1-based number of the photo (in the order given) where the value is printed. 0 when not found.")

const confidence = z
  .number()
  .describe(
    "Probability from 0 to 1 that the value is exactly what is printed AND sits in the right field. 0 when not found."
  )

const PrintedText = z.object({
  found: z.boolean().describe("true only if the value is printed on the packaging and legible"),
  value: z.string().describe('Exactly as printed (keep the spelling and capitalisation). "" when not found.'),
  image,
  confidence,
})

const PrintedDate = z.object({
  found: z.boolean(),
  value_as_printed: z.string().describe('Exactly as printed, e.g. "03/14/2026". "" when not found.'),
  iso_date: z
    .string()
    .describe('The same date as YYYY-MM-DD when it is unambiguous, otherwise "". Never guess a missing part.'),
  image,
  confidence,
})

export const PRODUCT_FORMATS = [
  "flower",
  "pre_roll",
  "infused_pre_roll",
  "vape_cartridge",
  "vape_pod",
  "disposable_vape",
  "vape_battery",
  "concentrate",
  "edible_gummy",
  "edible_chocolate",
  "edible_other",
  "beverage",
  "tincture",
  "topical",
  "capsule",
  "accessory",
  "other",
  "unknown",
] as const
export type ProductFormat = (typeof PRODUCT_FORMATS)[number]

export const STRAIN_TYPES_PRINTED = ["indica", "sativa", "hybrid", "cbd", "not_printed"] as const

export const POTENCY_ANALYTES = ["thc", "thca", "total_thc", "cbd", "cbda", "total_cbd", "total_cannabinoids", "other"] as const
export type PotencyAnalyte = (typeof POTENCY_ANALYTES)[number]

export const POTENCY_BASES = ["percent", "mg_per_unit", "mg_per_package", "mg_per_g", "other"] as const
export type PotencyBasis = (typeof POTENCY_BASES)[number]

export const PHOTO_VIEWS = [
  "front",
  "back",
  "side",
  "top",
  "bottom",
  "several_sides",
  "product_out_of_package",
  "other",
] as const

export const LABEL_LEGIBILITY = ["clear", "partly_legible", "unreadable", "no_label_visible"] as const
export type LabelLegibility = (typeof LABEL_LEGIBILITY)[number]

export const MARK_VISIBILITY = ["visible", "not_visible", "unclear"] as const
export type MarkVisibility = (typeof MARK_VISIBILITY)[number]

export const PACKAGING_CONCERNS = [
  "cartoon_or_character",
  "candy_lookalike",
  "toy_imagery",
  "youth_styling",
  "imitates_food_or_snack_brand",
  "depicts_person",
  "other",
] as const
export type PackagingConcernKind = (typeof PACKAGING_CONCERNS)[number]

const Photo = z.object({
  image,
  view: z.enum(PHOTO_VIEWS).describe("Which side of the package (or what) the photo shows."),
  label_legibility: z.enum(LABEL_LEGIBILITY),
  visible_description: z
    .string()
    .describe(
      "One neutral, factual sentence describing what the photo shows, for alt text: the item, its container or packaging, and the view (for example \"Front of a black vape cartridge box with a white label\"). Name only text that is printed. No opinions, no appeal, no effects, no flavours or tastes."
    ),
})

const Potency = z.object({
  analyte: z.enum(POTENCY_ANALYTES),
  label_as_printed: z.string().describe('The label as printed, e.g. "THC", "Total THC", "CBD".'),
  value_as_printed: z.string().describe('The number exactly as printed, without the unit, e.g. "85.2", "100", "<1".'),
  unit_as_printed: z.string().describe('The unit exactly as printed, e.g. "%", "mg", "mg/pc".'),
  basis: z
    .enum(POTENCY_BASES)
    .describe(
      "percent = %. mg_per_unit = per piece, serving, gummy or pre-roll. mg_per_package = per package or whole product. mg_per_g = mg/g. other = anything else or not stated."
    ),
  image,
  confidence,
})

const Mark = z.object({
  status: z
    .enum(MARK_VISIBILITY)
    .describe("visible = clearly present in at least one photo. not_visible = no photo shows it. unclear = a photo may show it but it cannot be confirmed."),
  image,
})

const Concern = z.object({
  kind: z.enum(PACKAGING_CONCERNS),
  description: z.string().describe("What on the packaging raises the concern, in one short neutral sentence."),
  image,
})

export const ListingExtractionSchema = z.object({
  is_cannabis_product_packaging: z
    .boolean()
    .describe("false when the photos do not show a packaged cannabis product (then leave every other field empty)."),
  multiple_products: z
    .boolean()
    .describe("true when the photos show more than one different product (different names, flavours or sizes)."),
  photos: z.array(Photo).describe("One entry per photo, in the order given."),
  brand: PrintedText.describe("The brand or company name printed as the product's brand (not the distributor or the licence holder)."),
  product_name: PrintedText.describe("The product's own name as printed (for example the product line plus flavour or strain)."),
  strain_name: PrintedText.describe("The strain or flavour name printed on the package, if any."),
  product_type_as_printed: PrintedText.describe(
    'The product type or format words printed, e.g. "Live Resin Cartridge", "Infused Pre-Rolls", "Gummies".'
  ),
  format: z.enum(PRODUCT_FORMATS).describe("The format the printed words and the package make clear. unknown when unsure."),
  format_confidence: confidence,
  net_weight: z.object({
    found: z.boolean(),
    value_as_printed: z.string().describe('Number exactly as printed, e.g. "3.5", "1", "0.5". "" when not found.'),
    unit_as_printed: z.string().describe('Unit exactly as printed, e.g. "g", "oz", "fl oz", "mL". "" when not found.'),
    text_as_printed: z.string().describe('The whole net weight text, e.g. "Net Wt. 3.5g (1/8 oz)". "" when not found.'),
    image,
    confidence,
  }),
  unit_count: z.object({
    found: z.boolean(),
    value_as_printed: z.string().describe('Number of pieces or units in the package as printed, e.g. "5", "10". "" when not found.'),
    text_as_printed: z.string().describe('The whole text, e.g. "5 x 0.5g pre-rolls", "10 pieces". "" when not found.'),
    image,
    confidence,
  }),
  strain_type: z.object({
    value: z.enum(STRAIN_TYPES_PRINTED).describe("Only when the word is printed on the package. not_printed otherwise."),
    as_printed: z.string().describe('Exactly as printed, e.g. "Indica", "Hybrid". "" when not printed.'),
    image,
    confidence,
  }),
  potency_as_printed: z
    .array(Potency)
    .describe("Every cannabinoid amount printed on the package (THC, CBD ...). [] when none is printed."),
  batch_or_lot: PrintedText.describe("Batch, lot or package id printed on the package."),
  packaged_on: PrintedDate.describe('"Packaged on", "Pkg date" or similar.'),
  test_date: PrintedDate.describe('A lab test date printed on the package ("Tested on").'),
  flavour: PrintedText.describe("A flavour printed as a product attribute (\"Flavor: Watermelon\"). Not inferred from colours or pictures."),
  universal_symbol: Mark.describe("California's universal cannabis symbol (triangle with a cannabis leaf and an exclamation mark)."),
  government_warning: Mark.describe('The "GOVERNMENT WARNING:" text required on California cannabis packaging.'),
  packaging_concerns: z
    .array(Concern)
    .describe(
      "Packaging features that could appeal to people under 21: cartoons or characters, a look like candy or a snack brand, toy imagery, youth styling, people. [] when none."
    ),
  notes: z
    .string()
    .describe('Short notes for staff about anything ambiguous, cut off or unreadable (max 3 sentences). "" if none.'),
})

export type ListingExtraction = z.infer<typeof ListingExtractionSchema>

// The writer's answer. Alt text per photo, keyed by the photo number.
export const ListingCopySchema = z.object({
  subtitle: z.string().describe('One line: format and size, e.g. "Indica flower · 3.5 g". No other words.'),
  description: z
    .string()
    .describe("Plain text, 40 to 90 words (fewer when there are few facts). Only the facts given."),
  alt_texts: z
    .array(
      z.object({
        image: z.number().int().describe("The photo number from the facts."),
        alt_text: z.string().describe("Concise alt text, at most 125 characters."),
      })
    )
    .describe("One entry per photo listed in the facts."),
})

export type ListingCopy = z.infer<typeof ListingCopySchema>

// Bulk grouping: one entry per photo, plus a group key the model assigns.
export const PhotoScanSchema = z.object({
  photos: z.array(
    z.object({
      image,
      brand_as_printed: z.string().describe('Brand printed on this photo. "" when none is legible.'),
      name_as_printed: z.string().describe('Product, strain or flavour name printed on this photo. "" when none is legible.'),
      size_as_printed: z.string().describe('Net weight or count printed on this photo. "" when none is legible.'),
      view: z.enum(PHOTO_VIEWS),
      group: z
        .string()
        .describe(
          'Short key shared by every photo of the same product (same brand, name and size), e.g. "p1", "p2". Photos you cannot place get "unknown".'
        ),
      group_confidence: confidence,
    })
  ),
})

export type PhotoScan = z.infer<typeof PhotoScanSchema>
