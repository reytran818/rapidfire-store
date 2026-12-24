import {
  hasAtMostTwoDecimals,
  interpretCell,
  parseNumber,
} from "./cells"
import {
  FIELD_KIND,
  LAB_FIELDS,
  MG_FIELDS,
  PERCENT_FIELDS,
  STRAIN_TYPES,
  type Issue,
  type KindInfo,
  type LabField,
  type LabPatch,
  type LabState,
  type LabValue,
  type PotencyUnit,
} from "./types"
import { normaliseStrainType, normaliseTermList } from "./vocab"

export type ValidateContext = {
  kind: KindInfo
  // Values currently stored, used for cross-field checks.
  current: LabState
  now?: Date
}

export type ValidateResult = {
  patch: LabPatch
  errors: Issue[]
  warnings: Issue[]
}

const MAX_MG = 100_000
const MAX_TERMS = 20

const FIELD_LABEL: Record<LabField, string> = {
  potency_unit: "potency_unit",
  thc_percentage: "thc_percentage",
  cbd_percentage: "cbd_percentage",
  total_cannabinoids_percentage: "total_cannabinoids_percentage",
  thc_mg_per_unit: "thc_mg_per_unit",
  cbd_mg_per_unit: "cbd_mg_per_unit",
  thc_mg_total: "thc_mg_total",
  cbd_mg_total: "cbd_mg_total",
  strain_type: "strain_type",
  effects: "effects",
  terpenes: "terpenes",
  lab_name: "lab_name",
  lab_tested_at: "lab_tested_at",
  lab_batch_id: "lab_batch_id",
  coa_url: "coa_url",
}

type Parsed =
  | { ok: true; value: LabValue; warnings?: Issue[] }
  | { ok: false; message: string; code: string }

function pad(n: number): string {
  return String(n).padStart(2, "0")
}

export function todayIso(now: Date): string {
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`
}

export function parseIsoDate(raw: unknown, now: Date): Parsed {
  let text: string
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) {
      return { ok: false, code: "invalid_date", message: "Not a valid date." }
    }
    text = `${raw.getUTCFullYear()}-${pad(raw.getUTCMonth() + 1)}-${pad(raw.getUTCDate())}`
  } else if (typeof raw === "string") {
    text = raw.trim()
  } else {
    return {
      ok: false,
      code: "invalid_date",
      message: "Use the format YYYY-MM-DD, for example 2026-03-15.",
    }
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(
    text
  )
  if (!match) {
    return {
      ok: false,
      code: "invalid_date",
      message: `"${text}" is not an ISO date. Use YYYY-MM-DD, for example 2026-03-15.`,
    }
  }
  const [, y, m, d] = match
  const year = Number(y)
  const month = Number(m)
  const day = Number(d)
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { ok: false, code: "invalid_date", message: `"${y}-${m}-${d}" is not a real calendar date.` }
  }
  const iso = `${y}-${m}-${d}`
  if (year < 2000) {
    return { ok: false, code: "date_too_old", message: `${iso} is before the year 2000.` }
  }
  if (iso > todayIso(now)) {
    return { ok: false, code: "date_in_future", message: `${iso} is in the future. Use the date the lab tested the sample.` }
  }
  return { ok: true, value: iso }
}

function parsePercent(raw: unknown): Parsed {
  const result = parseNumber(raw)
  if (!result.ok) {
    return { ok: false, code: "invalid_number", message: result.message }
  }
  if (result.value < 0 || result.value > 100) {
    return { ok: false, code: "percent_range", message: `${result.value} is outside 0 to 100.` }
  }
  if (!hasAtMostTwoDecimals(result.value)) {
    return { ok: false, code: "too_many_decimals", message: `${result.value} has more than 2 decimal places.` }
  }
  return { ok: true, value: result.value }
}

function parseMg(raw: unknown): Parsed {
  const result = parseNumber(raw)
  if (!result.ok) {
    return { ok: false, code: "invalid_number", message: result.message }
  }
  if (result.value < 0) {
    return { ok: false, code: "mg_negative", message: "mg values cannot be negative." }
  }
  if (result.value > MAX_MG) {
    return { ok: false, code: "mg_range", message: `${result.value} mg is above the limit of ${MAX_MG}.` }
  }
  if (!hasAtMostTwoDecimals(result.value)) {
    return { ok: false, code: "too_many_decimals", message: `${result.value} has more than 2 decimal places.` }
  }
  return { ok: true, value: result.value }
}

function parseUnit(raw: unknown): Parsed {
  if (typeof raw !== "string") {
    return { ok: false, code: "invalid_unit", message: "potency_unit must be percent or mg." }
  }
  const text = raw.trim().toLowerCase()
  if (["percent", "percentage", "pct", "%"].includes(text)) {
    return { ok: true, value: "percent" }
  }
  if (["mg", "milligram", "milligrams", "mgs"].includes(text)) {
    return { ok: true, value: "mg" }
  }
  return { ok: false, code: "invalid_unit", message: `"${raw}" is not valid. potency_unit must be percent or mg.` }
}

function parseStrainType(raw: unknown): Parsed {
  if (typeof raw !== "string") {
    return { ok: false, code: "invalid_strain_type", message: `strain_type must be one of ${STRAIN_TYPES.join(", ")}.` }
  }
  const normal = normaliseStrainType(raw)
  if (!normal) {
    return { ok: false, code: "invalid_strain_type", message: `"${raw}" is not a strain type. Use one of ${STRAIN_TYPES.join(", ")}.` }
  }
  const warnings: Issue[] = []
  if (normal !== raw.trim().toLowerCase()) {
    warnings.push({
      field: "strain_type",
      code: "normalised",
      message: `"${raw.trim()}" will be saved as "${normal}".`,
    })
  }
  return { ok: true, value: normal, warnings }
}

function parseText(raw: unknown, max: number, label: string): Parsed {
  if (typeof raw !== "string" && typeof raw !== "number") {
    return { ok: false, code: "invalid_text", message: `${label} must be text.` }
  }
  const text = String(raw).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim()
  if (!text) {
    return { ok: false, code: "invalid_text", message: `${label} is empty.` }
  }
  if (text.length > max) {
    return { ok: false, code: "text_too_long", message: `${label} is longer than ${max} characters.` }
  }
  return { ok: true, value: text }
}

export function parseCoaUrl(raw: unknown): Parsed {
  if (typeof raw !== "string") {
    return { ok: false, code: "invalid_url", message: "coa_url must be a web address starting with https://." }
  }
  const text = raw.trim()
  if (text.length > 2048) {
    return { ok: false, code: "invalid_url", message: "coa_url is too long (2048 characters at most)." }
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, code: "invalid_url", message: `"${text}" is not a valid web address.` }
  }
  if (url.protocol !== "https:") {
    return { ok: false, code: "url_not_https", message: "coa_url must start with https://." }
  }
  if (!url.hostname || !url.hostname.includes(".")) {
    return { ok: false, code: "invalid_url", message: `"${text}" is not a valid web address.` }
  }
  if (url.username || url.password) {
    return { ok: false, code: "invalid_url", message: "coa_url must not contain a username or password." }
  }
  return { ok: true, value: text }
}

function parseList(field: "effects" | "terpenes", raw: unknown): Parsed {
  if (typeof raw !== "string" && !Array.isArray(raw)) {
    return { ok: false, code: "invalid_list", message: `${field} must be a list of words separated by semicolons.` }
  }
  if (Array.isArray(raw) && raw.some((item) => typeof item !== "string")) {
    return { ok: false, code: "invalid_list", message: `${field} must contain text only.` }
  }
  const list = normaliseTermList(field, raw as string | string[])
  if (list.terms.length === 0) {
    return { ok: false, code: "invalid_list", message: `${field} has no usable words.` }
  }
  if (list.terms.length > MAX_TERMS) {
    return { ok: false, code: "too_many_terms", message: `${field} has ${list.terms.length} entries (maximum ${MAX_TERMS}).` }
  }
  const warnings: Issue[] = []
  if (list.unknown.length > 0) {
    warnings.push({
      field,
      code: "unknown_term",
      message: `Not in the standard ${field} list: ${list.unknown.join(", ")}. It will be saved as typed.`,
    })
  }
  return { ok: true, value: list.terms, warnings }
}

function parseField(field: LabField, raw: unknown, now: Date): Parsed {
  switch (FIELD_KIND[field]) {
    case "unit":
      return parseUnit(raw)
    case "percent":
      return parsePercent(raw)
    case "mg":
      return parseMg(raw)
    case "strain_type":
      return parseStrainType(raw)
    case "list":
      return parseList(field as "effects" | "terpenes", raw)
    case "date":
      return parseIsoDate(raw, now)
    case "url":
      return parseCoaUrl(raw)
    case "text":
      return parseText(raw, field === "lab_name" ? 120 : 80, FIELD_LABEL[field])
  }
}

function num(value: LabValue | undefined): number | null {
  return typeof value === "number" ? value : null
}

// Validates a set of raw cells for one product. Missing keys and empty cells
// leave the field alone; `CLEAR` / null erases it. Nothing is ever filled in
// except potency_unit, which is taken from the columns the row filled when
// the product has no unit yet and the row used only one family.
export function validateLabInput(
  input: Partial<Record<LabField, unknown>>,
  ctx: ValidateContext
): ValidateResult {
  const now = ctx.now ?? new Date()
  const patch: LabPatch = {}
  const errors: Issue[] = []
  const warnings: Issue[] = []

  for (const field of LAB_FIELDS) {
    if (!(field in input)) {
      continue
    }
    const intent = interpretCell(input[field])
    if (intent.kind === "skip") {
      continue
    }
    if (intent.kind === "clear") {
      patch[field] = null
      continue
    }
    const parsed = parseField(field, intent.value, now)
    if (!parsed.ok) {
      errors.push({ field, code: parsed.code, message: parsed.message })
      continue
    }
    patch[field] = parsed.value
    if (parsed.warnings) {
      warnings.push(...parsed.warnings)
    }
  }

  const setFields = (fields: LabField[]) =>
    fields.filter((f) => patch[f] !== undefined && patch[f] !== null)

  // potency_unit: infer only from what the row itself filled.
  if (patch.potency_unit === undefined && ctx.current.potency_unit === null) {
    const hasPercent = setFields(PERCENT_FIELDS).length > 0
    const hasMg = setFields(MG_FIELDS).length > 0
    if (hasPercent && hasMg) {
      errors.push({
        field: "potency_unit",
        code: "unit_ambiguous",
        message: "Both percent and mg columns are filled. Set potency_unit to percent or mg.",
      })
    } else if (hasPercent) {
      patch.potency_unit = "percent"
    } else if (hasMg) {
      patch.potency_unit = "mg"
    }
  }

  const merged: LabState = { ...ctx.current }
  for (const field of LAB_FIELDS) {
    if (patch[field] !== undefined) {
      merged[field] = patch[field] ?? (FIELD_KIND[field] === "list" ? [] : null)
    }
  }
  const unit = merged.potency_unit as PotencyUnit | null

  // Percent products: THC + CBD cannot exceed 100.
  const touchesPercent = PERCENT_FIELDS.some((f) => patch[f] !== undefined)
  if (touchesPercent && unit !== "mg") {
    const thc = num(merged.thc_percentage)
    const cbd = num(merged.cbd_percentage)
    if (thc !== null && cbd !== null && thc + cbd > 100 + 1e-9) {
      errors.push({
        field: "cbd_percentage",
        code: "percent_sum",
        message: `THC ${thc}% + CBD ${cbd}% is ${Math.round((thc + cbd) * 100) / 100}%, which is more than 100%.`,
      })
    }
    const total = num(merged.total_cannabinoids_percentage)
    if (total !== null) {
      const parts = (thc ?? 0) + (cbd ?? 0)
      if (parts > total + 0.005 && (thc !== null || cbd !== null)) {
        warnings.push({
          field: "total_cannabinoids_percentage",
          code: "total_below_parts",
          message: `Total cannabinoids ${total}% is lower than THC + CBD (${Math.round(parts * 100) / 100}%). Check the certificate.`,
        })
      }
    }
  }

  // mg products: per-unit cannot exceed the package total.
  for (const [perUnit, total] of [
    ["thc_mg_per_unit", "thc_mg_total"],
    ["cbd_mg_per_unit", "cbd_mg_total"],
  ] as const) {
    if (patch[perUnit] === undefined && patch[total] === undefined) {
      continue
    }
    const a = num(merged[perUnit])
    const b = num(merged[total])
    if (a !== null && b !== null && a > b + 1e-9) {
      errors.push({
        field: perUnit,
        code: "per_unit_exceeds_total",
        message: `${perUnit} (${a} mg) is larger than ${total} (${b} mg).`,
      })
    }
  }

  // Unit consistency. Only ever warnings: categories can be wrong or unusual.
  const usesPercent = setFields(PERCENT_FIELDS).length > 0
  const usesMg = setFields(MG_FIELDS).length > 0
  if (unit === "percent" && usesMg) {
    warnings.push({
      field: "potency_unit",
      code: "unit_fields_mismatch",
      message: "potency_unit is percent but mg columns are filled. The storefront will show percent.",
    })
  }
  if (unit === "mg" && usesPercent) {
    warnings.push({
      field: "potency_unit",
      code: "unit_fields_mismatch",
      message: "potency_unit is mg but percent columns are filled. The storefront will show mg.",
    })
  }
  const effectiveUnit: PotencyUnit | null =
    unit ?? (usesPercent && !usesMg ? "percent" : usesMg && !usesPercent ? "mg" : null)
  if (effectiveUnit && ctx.kind.kind === "percent" && effectiveUnit === "mg") {
    warnings.push({
      field: "potency_unit",
      code: "category_unit_mismatch",
      message: `This product is in a category normally measured in percent (${ctx.kind.reason}) but mg values were entered. Check it is right.`,
    })
  }
  if (effectiveUnit && ctx.kind.kind === "mg" && effectiveUnit === "percent") {
    warnings.push({
      field: "potency_unit",
      code: "category_unit_mismatch",
      message: `This product is in a category normally measured in mg (${ctx.kind.reason}) but percent values were entered. Check it is right.`,
    })
  }
  if (ctx.kind.kind === "none" && (usesPercent || usesMg)) {
    warnings.push({
      field: "potency_unit",
      code: "category_no_potency",
      message: `This product is in a category that normally has no potency (${ctx.kind.reason}).`,
    })
  }

  return { patch, errors, warnings }
}
