import type {
  LabelLegibility,
  ListingExtraction,
  MarkVisibility,
  PackagingConcernKind,
  PotencyAnalyte,
  PotencyBasis,
  ProductFormat,
} from "./schema"

// Turns the model's transcription into the assistant's working shape:
// "not found" becomes null, numbers are parsed from the printed text (never
// from the model's interpretation), confidences are clamped to 0..1 and photo
// numbers checked against the photos actually sent. Nothing here invents a
// value.

export type Read<T> = {
  value: T
  as_printed: string
  image: number | null
  confidence: number
}

export type ReadDate = { iso: string | null; as_printed: string; image: number | null; confidence: number }

export type PotencyRead = {
  analyte: PotencyAnalyte
  label: string
  value: number | null
  as_printed: string
  unit: string
  basis: PotencyBasis
  image: number | null
  confidence: number
}

export type PhotoRead = {
  image: number
  view: string
  label_legibility: LabelLegibility
  visible_description: string
}

export type ListingFactsRead = {
  is_product_packaging: boolean
  multiple_products: boolean
  photos: PhotoRead[]
  brand: Read<string> | null
  product_name: Read<string> | null
  strain_name: Read<string> | null
  product_type: Read<string> | null
  format: ProductFormat
  format_confidence: number
  // Parsed number + unit as printed ("3.5" + "g").
  net_weight: (Read<number> & { unit: string; text: string }) | null
  unit_count: (Read<number> & { text: string }) | null
  strain_type: Read<"indica" | "sativa" | "hybrid" | "cbd"> | null
  potency: PotencyRead[]
  batch_or_lot: Read<string> | null
  packaged_on: ReadDate | null
  test_date: ReadDate | null
  flavour: Read<string> | null
  universal_symbol: { status: MarkVisibility; image: number | null }
  government_warning: { status: MarkVisibility; image: number | null }
  packaging_concerns: Array<{ kind: PackagingConcernKind; description: string; image: number | null }>
  notes: string
}

export function clampConfidence(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : 0
  return Math.min(1, Math.max(0, Math.round(n * 1000) / 1000))
}

function imageNumber(value: unknown, imageCount: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= imageCount ? value : null
}

function clean(text: unknown, max = 300): string {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, max) : ""
}

function text(
  field: { found: boolean; value: string; image: number; confidence: number },
  imageCount: number
): Read<string> | null {
  const value = clean(field?.value, 200)
  if (!field?.found || !value) {
    return null
  }
  return { value, as_printed: value, image: imageNumber(field.image, imageCount), confidence: clampConfidence(field.confidence) }
}

/** "3.5" -> 3.5, "1,000" -> 1000, "1/8" -> 0.125, "<1" or "ND" -> null. */
export function parsePrintedNumber(raw: string): number | null {
  const value = raw.trim().replace(/,/g, "")
  const fraction = value.match(/^(\d+)\s*\/\s*(\d+)$/)
  if (fraction) {
    const den = Number(fraction[2])
    return den ? Number(fraction[1]) / den : null
  }
  if (!/^\d*\.?\d+$/.test(value)) {
    return null
  }
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function date(
  field: { found: boolean; value_as_printed: string; iso_date: string; image: number; confidence: number },
  imageCount: number
): ReadDate | null {
  const asPrinted = clean(field?.value_as_printed, 60)
  if (!field?.found || !asPrinted) {
    return null
  }
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(field.iso_date ?? "") && !Number.isNaN(Date.parse(field.iso_date))
    ? field.iso_date
    : null
  return { iso, as_printed: asPrinted, image: imageNumber(field.image, imageCount), confidence: clampConfidence(field.confidence) }
}

export function normaliseExtraction(output: ListingExtraction, imageCount: number): ListingFactsRead {
  const isPackaging = output.is_cannabis_product_packaging === true
  const photos: PhotoRead[] = []
  for (const photo of output.photos ?? []) {
    const image = imageNumber(photo.image, imageCount)
    if (image && !photos.some((p) => p.image === image)) {
      photos.push({
        image,
        view: photo.view,
        label_legibility: photo.label_legibility,
        visible_description: clean(photo.visible_description, 300),
      })
    }
  }
  photos.sort((a, b) => a.image - b.image)

  if (!isPackaging) {
    return {
      is_product_packaging: false,
      multiple_products: false,
      photos,
      brand: null,
      product_name: null,
      strain_name: null,
      product_type: null,
      format: "unknown",
      format_confidence: 0,
      net_weight: null,
      unit_count: null,
      strain_type: null,
      potency: [],
      batch_or_lot: null,
      packaged_on: null,
      test_date: null,
      flavour: null,
      universal_symbol: { status: "unclear", image: null },
      government_warning: { status: "unclear", image: null },
      packaging_concerns: [],
      notes: clean(output.notes, 500),
    }
  }

  const nw = output.net_weight
  const nwValue = nw?.found ? parsePrintedNumber(nw.value_as_printed ?? "") : null
  const uc = output.unit_count
  const ucValue = uc?.found ? parsePrintedNumber(uc.value_as_printed ?? "") : null
  const st = output.strain_type

  return {
    is_product_packaging: true,
    multiple_products: output.multiple_products === true,
    photos,
    brand: text(output.brand, imageCount),
    product_name: text(output.product_name, imageCount),
    strain_name: text(output.strain_name, imageCount),
    product_type: text(output.product_type_as_printed, imageCount),
    format: output.format ?? "unknown",
    format_confidence: clampConfidence(output.format_confidence),
    net_weight:
      nwValue !== null && nwValue > 0 && clean(nw.unit_as_printed, 20)
        ? {
            value: nwValue,
            as_printed: clean(nw.value_as_printed, 20),
            unit: clean(nw.unit_as_printed, 20),
            text: clean(nw.text_as_printed, 120),
            image: imageNumber(nw.image, imageCount),
            confidence: clampConfidence(nw.confidence),
          }
        : null,
    unit_count:
      ucValue !== null && Number.isInteger(ucValue) && ucValue > 0
        ? {
            value: ucValue,
            as_printed: clean(uc.value_as_printed, 20),
            text: clean(uc.text_as_printed, 120),
            image: imageNumber(uc.image, imageCount),
            confidence: clampConfidence(uc.confidence),
          }
        : null,
    strain_type:
      st && st.value !== "not_printed" && clean(st.as_printed, 40)
        ? {
            value: st.value,
            as_printed: clean(st.as_printed, 40),
            image: imageNumber(st.image, imageCount),
            confidence: clampConfidence(st.confidence),
          }
        : null,
    potency: (output.potency_as_printed ?? [])
      .filter((p) => clean(p.value_as_printed, 30))
      .map((p) => ({
        analyte: p.analyte,
        label: clean(p.label_as_printed, 60),
        value: parsePrintedNumber(p.value_as_printed),
        as_printed: clean(p.value_as_printed, 30),
        unit: clean(p.unit_as_printed, 20),
        basis: p.basis,
        image: imageNumber(p.image, imageCount),
        confidence: clampConfidence(p.confidence),
      })),
    batch_or_lot: text(output.batch_or_lot, imageCount),
    packaged_on: date(output.packaged_on, imageCount),
    test_date: date(output.test_date, imageCount),
    flavour: text(output.flavour, imageCount),
    universal_symbol: {
      status: output.universal_symbol?.status ?? "unclear",
      image: imageNumber(output.universal_symbol?.image, imageCount),
    },
    government_warning: {
      status: output.government_warning?.status ?? "unclear",
      image: imageNumber(output.government_warning?.image, imageCount),
    },
    packaging_concerns: (output.packaging_concerns ?? []).map((c) => ({
      kind: c.kind,
      description: clean(c.description, 300),
      image: imageNumber(c.image, imageCount),
    })),
    notes: clean(output.notes, 500),
  }
}
