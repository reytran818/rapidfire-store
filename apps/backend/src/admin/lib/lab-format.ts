import type { LabFieldName, LabProduct, LabValue } from "./lab-types"

export const FIELD_LABELS: Record<LabFieldName, string> = {
  potency_unit: "Potency unit",
  thc_percentage: "THC %",
  cbd_percentage: "CBD %",
  total_cannabinoids_percentage: "Total cannabinoids %",
  thc_mg_per_unit: "THC mg per unit",
  cbd_mg_per_unit: "CBD mg per unit",
  thc_mg_total: "THC mg total",
  cbd_mg_total: "CBD mg total",
  strain_type: "Strain type",
  effects: "Effects",
  terpenes: "Terpenes",
  lab_name: "Lab",
  lab_tested_at: "Tested on",
  lab_batch_id: "Lab batch ID",
  coa_url: "COA link",
}

export function humanTerm(term: string): string {
  const text = term.replace(/_/g, " ")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function formatValue(field: LabFieldName, value: LabValue | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "empty"
  }
  if (Array.isArray(value)) {
    return value.length ? value.map(humanTerm).join(", ") : "empty"
  }
  if (field === "potency_unit") {
    return value === "percent" ? "Percent (%)" : value === "mg" ? "Milligrams (mg)" : String(value)
  }
  if (field.endsWith("percentage")) {
    return `${value}%`
  }
  if (field.includes("mg")) {
    return `${value} mg`
  }
  if (field === "effects" || field === "terpenes" || field === "strain_type") {
    return humanTerm(String(value))
  }
  return String(value)
}

export function isPlaceholderZero(product: LabProduct): boolean {
  const lab = product.lab
  const values = [
    lab.thc_percentage,
    lab.thc_mg_per_unit,
    lab.thc_mg_total,
    lab.cbd_percentage,
    lab.cbd_mg_per_unit,
    lab.cbd_mg_total,
  ].filter(
    (v) => typeof v === "number"
  ) as number[]
  return (
    values.length > 0 &&
    values.every((v) => v === 0) &&
    !product.lab_meta.data_source &&
    !lab.coa_url &&
    !lab.lab_tested_at
  )
}

// One line for the table: the potency that applies to this product.
export function potencySummary(product: LabProduct): string {
  if (isPlaceholderZero(product)) {
    return "Not entered"
  }
  const lab = product.lab
  const unit =
    (lab.potency_unit as string | null) ??
    (product.expected_unit === "mg" || product.expected_unit === "percent" ? product.expected_unit : null)
  const parts: string[] = []
  const num = (v: LabValue) => (typeof v === "number" ? v : null)
  if (unit === "mg") {
    if (num(lab.thc_mg_per_unit) !== null) parts.push(`THC ${lab.thc_mg_per_unit} mg/unit`)
    if (num(lab.thc_mg_total) !== null) parts.push(`THC ${lab.thc_mg_total} mg total`)
    if (num(lab.cbd_mg_per_unit) !== null) parts.push(`CBD ${lab.cbd_mg_per_unit} mg/unit`)
    if (num(lab.cbd_mg_total) !== null) parts.push(`CBD ${lab.cbd_mg_total} mg total`)
  } else {
    if (num(lab.thc_percentage) !== null) parts.push(`THC ${lab.thc_percentage}%`)
    if (num(lab.cbd_percentage) !== null) parts.push(`CBD ${lab.cbd_percentage}%`)
  }
  return parts.length ? parts.join(" / ") : "Not entered"
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return ""
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ""
  }
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
}

export function formatDate(value: string | null | undefined): string {
  if (!value) {
    return ""
  }
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" })
}

export const SOURCE_LABEL: Record<string, string> = {
  manual: "Entered by hand",
  bulk_upload: "Bulk upload",
  coa_ai: "Read from lab certificate, confirmed by staff",
}

/** Read-only label for the studio photo a product shows (cut-out, original photo or none). */
export const PHOTO_STATE_LABEL: Record<LabProduct["photo_state"], string> = {
  cutout: "cut-out photo",
  original: "original photo",
  none: "no photo",
}
