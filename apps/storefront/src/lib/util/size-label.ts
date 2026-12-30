/**
 * Size ("denomination") labels, ported from the original Rapid Fire store
 * (utils/formatDenomination.ts and utils/denominationMaps.ts) so output is
 * identical: flower "3.5 g / 7 g / 14 g / 1 oz / 2 oz", counts "1 unit / 3 units".
 */

const FRACTIONS: Record<string, string> = {
  "0.125": "⅛",
  "0.25": "¼",
  "0.5": "½",
  "1": "1",
  "2": "2",
  "3": "3",
  "4": "4",
  "5": "5",
  "6": "6",
  "7": "7",
  "8": "8",
  "9": "9",
  "10": "10",
}

const GRAMS: Record<string, string> = {
  "0.125": "3.5",
  "0.25": "7",
  "0.5": "14",
  "1": "28",
}

/** Label for a denomination and unit: oz < 1 as grams, exactly 1 as "1 oz", else fraction + unit. */
export function formatSize(denomination: string | number, unit: string): string {
  const denomStr = String(denomination)
  const value = Number(denomination)
  const unitLower = unit?.toLowerCase() ?? ""
  const fraction = FRACTIONS[denomStr] ?? denomStr
  const grams = GRAMS[denomStr]

  if (unitLower === "oz" && value < 1 && grams) return `${grams} g`
  if (unitLower === "oz" && value === 1) return "1 oz"
  if (unitLower === "oz" && value > 1) return `${fraction} oz`
  if (unitLower === "unit" || unitLower === "units") {
    return `${fraction} ${value > 1 ? "units" : "unit"}`
  }
  return `${fraction} ${unit}`
}

/**
 * Label for a variant. Uses the variant's `denomination` and the product's
 * `unit` when the catalog data has them, otherwise parses the variant title
 * ("0.125oz", "3 units"). Falls back to the title as-is.
 */
export function sizeLabel(opts: {
  title?: string | null
  denomination?: unknown
  unit?: string | null
}): string {
  const title = opts.title ?? ""
  const match = title.match(/^\s*(\d*\.?\d+)\s*([a-zA-Z]+)?/)
  const parsedDenom =
    opts.denomination !== undefined &&
    opts.denomination !== null &&
    opts.denomination !== "" &&
    !Number.isNaN(Number(opts.denomination))
      ? Number(opts.denomination)
      : match
      ? Number(match[1])
      : null
  const unit = opts.unit || match?.[2] || null
  if (parsedDenom === null || !unit) return title
  return formatSize(parsedDenom, unit)
}

/** Reads one known key from untyped metadata without exposing the rest. */
export const metaValue = (
  metadata: Record<string, unknown> | null | undefined,
  key: string
): unknown => (metadata ? metadata[key] : undefined)
