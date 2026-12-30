// The size words of a tip, by the same rule as the storefront's catalog (apps/storefront/src/lib/util/size-label.ts):
// the variant's `denomination` first, the title only as the fallback. Kept as a small port because the backend cannot
// import the storefront; the tests pin the outputs the catalog gives for the same inputs.

const FRACTIONS: Record<string, string> = { "0.125": "⅛", "0.25": "¼", "0.5": "½" }
const GRAMS: Record<string, string> = { "0.125": "3.5", "0.25": "7", "0.5": "14", "1": "28" }

export function formatSize(denomination: string | number, unit: string): string {
  const text = String(denomination)
  const value = Number(denomination)
  const lower = unit.toLowerCase()
  const fraction = FRACTIONS[text] ?? text
  if (lower === "oz" && value < 1 && GRAMS[text]) return `${GRAMS[text]} g`
  if (lower === "oz" && value === 1) return "1 oz"
  if (lower === "oz" && value > 1) return `${fraction} oz`
  if (lower === "unit" || lower === "units") return `${fraction} ${value > 1 ? "units" : "unit"}`
  return `${fraction} ${unit}`
}

export function tipSizeLabel(opts: { title?: string | null; denomination?: unknown; unit?: unknown }): string {
  const title = opts.title ?? ""
  const match = title.match(/^\s*(\d*\.?\d+)\s*([a-zA-Z]+)?/)
  const d = opts.denomination
  const hasDenomination = d !== undefined && d !== null && d !== "" && !Number.isNaN(Number(d))
  const denom = hasDenomination ? Number(d) : match ? Number(match[1]) : null
  const unit = (typeof opts.unit === "string" && opts.unit) || match?.[2] || null
  if (denom === null || !unit) return title
  return formatSize(denom, unit)
}
