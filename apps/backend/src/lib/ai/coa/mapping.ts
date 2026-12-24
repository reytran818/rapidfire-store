import { parseCoaUrl } from "../../lab-data/validate"
import type { KindInfo, LabField, LabState, LabValue, PotencyUnit } from "../../lab-data/types"
import { normaliseTerm } from "../../lab-data/vocab"
import type {
  AnalyteValue,
  CoaExtraction,
  MeasurementValue,
  TerpeneValue,
} from "./normalise"
import type { MeasurementBasis, PanelKey, PotencyKey, SampleCategory } from "./schema"
import { nameSimilarity, normaliseBatchId } from "./similarity"

// Maps a normalised COA reading onto the lab-data fields of one product.
// Pure: no database, no model. The result is a list of proposals that staff
// confirm or edit; nothing here is ever written by itself.
//
// Rules that keep the store honest:
// - total THC / total CBD come only from a row the COA labels as a total;
//   nothing is added, multiplied or converted (no THCa x 0.877);
// - mg/g is never turned into percent, and per-gram is never turned into
//   per-unit; when the COA only has the "wrong" unit, nothing is proposed;
// - ND / <LOQ are never entered as 0;
// - effects and strain type are never proposed (a COA does not state them).

export const PRESELECT_CONFIDENCE = 0.8
export const STALE_AFTER_MONTHS = 12
export const NAME_MISMATCH_BELOW = 0.5
export const MAX_TERPENES = 10

export type ProductContext = {
  id: string
  title: string
  handle: string
  kind: KindInfo
  state: LabState
  // lab_batch_id plus the legacy strain_profile.batch_id, when present.
  batch_ids: string[]
}

export type Severity = "critical" | "warning" | "info"

export type CoaWarning = {
  code: string
  severity: Severity
  message: string
  page?: number | null
}

export type Proposal = {
  field: LabField
  value: LabValue
  as_printed: string
  source: string
  page: number | null
  confidence: number
  // Ticked by default in the review. Never true for a guess-adjacent source
  // (a fallback analyte, a report date used as test date, low confidence).
  preselect: boolean
  notes: string[]
  // coa_url only: the link's host, shown prominently in the review, and
  // whether it is on the owner's list of known lab websites.
  link?: { host: string; known_lab: boolean } | null
}

export type MappingResult = {
  unit: PotencyUnit | null
  unit_reason: string
  proposals: Proposal[]
  warnings: CoaWarning[]
}

export type MappingOptions = {
  now?: Date
  // URL of the stored certificate in the File module, if any.
  stored_file_url?: string | null
  // Hosts of known lab websites (COA_KNOWN_LAB_DOMAINS); empty = none known.
  known_lab_domains?: string[]
}

/** The link's host, lowercased, or null when it is not a valid URL. */
export function linkHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "")
  } catch {
    return null
  }
}

/** True when the host is a listed lab domain or a subdomain of one. */
export function isKnownLabHost(host: string, domains: string[]): boolean {
  return domains
    .map((d) => d.trim().toLowerCase().replace(/^\*?\./, "").replace(/\.$/, ""))
    .filter(Boolean)
    .some((d) => host === d || host.endsWith(`.${d}`))
}

/** COA_KNOWN_LAB_DOMAINS: comma-separated hosts, e.g. "sclabs.com, steephill.com". */
export function knownLabDomains(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.COA_KNOWN_LAB_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
}

const PERCENT_CATEGORIES: SampleCategory[] = ["flower", "pre_roll", "vape", "concentrate"]
const MG_CATEGORIES: SampleCategory[] = ["edible", "beverage", "tincture", "capsule", "topical"]

const ANALYTE_LABEL: Record<PotencyKey, string> = {
  thc: "THC",
  thca: "THCa",
  delta9_thc: "Δ9-THC",
  cbd: "CBD",
  cbda: "CBDa",
  total_thc: "Total THC",
  total_cbd: "Total CBD",
  total_cannabinoids: "Total cannabinoids",
}

const BASIS_LABEL: Record<MeasurementBasis, string> = {
  percent: "%",
  mg_per_g: "mg/g",
  mg_per_unit: "mg per unit",
  mg_per_package: "mg per package",
  mg_per_ml: "mg/mL",
  other: "other unit",
}

const PANEL_LABEL: Record<PanelKey, string> = {
  overall: "Overall result",
  pesticides: "Pesticides",
  heavy_metals: "Heavy metals",
  microbials: "Microbials",
  mycotoxins: "Mycotoxins",
  residual_solvents: "Residual solvents",
  moisture: "Moisture / water activity",
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function hasMoreThanTwoDecimals(value: number): boolean {
  return Math.abs(round2(value) - value) > 1e-9
}

function measurementsWith(analyte: AnalyteValue | null, basis: MeasurementBasis): MeasurementValue[] {
  return (analyte?.measurements ?? []).filter((m) => m.basis === basis)
}

function hasBasis(extraction: CoaExtraction, keys: PotencyKey[], bases: MeasurementBasis[]): boolean {
  return keys.some((key) => bases.some((basis) => measurementsWith(extraction.potency[key], basis).length > 0))
}

// percent vs mg: the product's category decides; the COA's sample type and
// then the columns it prints only decide when the category does not.
export function chooseUnit(
  extraction: CoaExtraction,
  kind: KindInfo | null
): { unit: PotencyUnit | null; reason: string } {
  if (kind?.kind === "percent" || kind?.kind === "mg") {
    return { unit: kind.kind, reason: kind.reason }
  }
  if (PERCENT_CATEGORIES.includes(extraction.sample_category)) {
    return { unit: "percent", reason: `COA sample type ${extraction.sample_category.replace("_", " ")}` }
  }
  if (MG_CATEGORIES.includes(extraction.sample_category)) {
    return { unit: "mg", reason: `COA sample type ${extraction.sample_category}` }
  }
  const keys: PotencyKey[] = ["total_thc", "thc", "delta9_thc", "total_cbd", "cbd"]
  const mg = hasBasis(extraction, keys, ["mg_per_unit", "mg_per_package"])
  const pct = hasBasis(extraction, keys, ["percent"])
  if (mg && !pct) {
    return { unit: "mg", reason: "the COA prints mg per unit or package" }
  }
  if (pct && !mg) {
    return { unit: "percent", reason: "the COA prints percent" }
  }
  return { unit: null, reason: "could not tell percent from mg" }
}

type Pick = {
  key: PotencyKey
  measurement: MeasurementValue
}

// Walks the analytes in order and stops at the first one the COA prints in
// the wanted basis, whether or not it is a number: if Total THC is printed as
// ND, we do not fall through to another row.
function pickAnalyte(
  extraction: CoaExtraction,
  order: PotencyKey[],
  basis: MeasurementBasis
): Pick | null {
  for (const key of order) {
    const candidates = measurementsWith(extraction.potency[key], basis)
    if (candidates.length) {
      const best = [...candidates].sort((a, b) => b.confidence - a.confidence)[0]
      return { key, measurement: best }
    }
  }
  return null
}

function qualifierText(m: MeasurementValue): string {
  switch (m.qualifier) {
    case "not_detected":
      return "not detected"
    case "below_loq":
      return "below the limit of quantitation"
    case "not_tested":
      return "not tested"
    default:
      return "not a plain number"
  }
}

function potencyProposal(
  extraction: CoaExtraction,
  field: LabField,
  order: PotencyKey[],
  basis: MeasurementBasis,
  // Analytes that are a fallback, not the field's real meaning.
  fallbacks: PotencyKey[],
  notes: string[]
): Proposal | null {
  const pick = pickAnalyte(extraction, order, basis)
  if (!pick) {
    return null
  }
  const m = pick.measurement
  const label = ANALYTE_LABEL[pick.key]
  if (m.value === null) {
    notes.push(
      `${label} is printed as "${m.as_printed}" (${qualifierText(m)}) on page ${m.page ?? "?"}; ${field} was left empty. Enter it by hand if it should be 0.`
    )
    return null
  }
  const fieldNotes: string[] = []
  let value = m.value
  if (hasMoreThanTwoDecimals(value)) {
    value = round2(value)
    fieldNotes.push(`Printed ${m.as_printed}; the store keeps 2 decimals, so it is ${value}.`)
  }
  const isFallback = fallbacks.includes(pick.key)
  if (isFallback) {
    fieldNotes.push(
      pick.key === "delta9_thc"
        ? "The COA prints no Total THC row, so this is Δ9-THC only. For raw flower this can be far below total THC. Tick it only if that is what you want to show."
        : `The COA prints no total row; this is ${label}.`
    )
  }
  if (m.confidence < PRESELECT_CONFIDENCE) {
    fieldNotes.push(`Low confidence (${Math.round(m.confidence * 100)}%). Check it against the certificate.`)
  }
  return {
    field,
    value,
    as_printed: `${m.as_printed} ${m.unit}`.trim(),
    source: `${label} (${BASIS_LABEL[basis]})`,
    page: m.page,
    confidence: m.confidence,
    preselect: !isFallback && m.confidence >= PRESELECT_CONFIDENCE,
    notes: fieldNotes,
  }
}

function textProposal(
  field: LabField,
  located: { value: string; as_printed: string; page: number | null; confidence: number } | null,
  source: string,
  maxLength: number
): Proposal | null {
  if (!located) {
    return null
  }
  const notes: string[] = []
  let value = located.value
  if (value.length > maxLength) {
    return null
  }
  value = value.trim()
  if (located.confidence < PRESELECT_CONFIDENCE) {
    notes.push(`Low confidence (${Math.round(located.confidence * 100)}%). Check it against the certificate.`)
  }
  return {
    field,
    value,
    as_printed: located.as_printed,
    source,
    page: located.page,
    confidence: located.confidence,
    preselect: located.confidence >= PRESELECT_CONFIDENCE,
    notes,
  }
}

export type TerpeneMapping = {
  terms: string[]
  used: TerpeneValue[]
  unknown: string[]
  not_detected: number
  dropped: string[]
}

// Detected terpenes (a positive number), strongest first, mapped onto the
// controlled vocabulary. Names outside it are reported, not saved.
export function mapTerpenes(terpenes: TerpeneValue[], max = MAX_TERPENES): TerpeneMapping {
  const detected = terpenes.filter((t) => t.value !== null && t.value > 0)
  const rank = (t: TerpeneValue) => (t.basis === "percent" ? 0 : t.basis === "mg_per_g" ? 1 : 2)
  const sorted = [...detected].sort((a, b) => rank(a) - rank(b) || (b.value ?? 0) - (a.value ?? 0))
  const terms: string[] = []
  const used: TerpeneValue[] = []
  const unknown: string[] = []
  const dropped: string[] = []
  for (const terpene of sorted) {
    const term = normaliseTerm("terpenes", terpene.name)
    if (!term) {
      continue
    }
    if (!term.known) {
      unknown.push(terpene.name)
      continue
    }
    if (terms.includes(term.term)) {
      continue
    }
    if (terms.length >= max) {
      dropped.push(term.term)
      continue
    }
    terms.push(term.term)
    used.push(terpene)
  }
  return { terms, used, unknown, not_detected: terpenes.length - detected.length, dropped }
}

function monthsBetween(isoDate: string, now: Date): number {
  const [y, m, d] = isoDate.split("-").map(Number)
  let months = (now.getUTCFullYear() - y) * 12 + (now.getUTCMonth() + 1 - m)
  if (now.getUTCDate() < d) {
    months -= 1
  }
  return months
}

export function mapExtraction(
  extraction: CoaExtraction,
  product: ProductContext | null,
  options: MappingOptions = {}
): MappingResult {
  const now = options.now ?? new Date()
  const warnings: CoaWarning[] = []
  const proposals: Proposal[] = []

  if (!extraction.is_coa) {
    warnings.push({
      code: "not_a_coa",
      severity: "critical",
      message: "This file does not look like a cannabis certificate of analysis. Nothing was proposed.",
    })
    return { unit: null, unit_reason: "not a certificate", proposals, warnings }
  }

  // ---- safety panels -------------------------------------------------------
  const failed = (Object.entries(extraction.safety) as Array<[PanelKey, (typeof extraction.safety)[PanelKey]]>).filter(
    ([, panel]) => panel?.result === "fail"
  )
  for (const [key, panel] of failed) {
    warnings.push({
      code: "panel_failed",
      severity: "critical",
      message: `${PANEL_LABEL[key]}: the certificate reports ${panel?.as_printed || "FAIL"}${panel?.page ? ` (page ${panel.page})` : ""}. A batch that failed a required test must not be sold. Check with the owner before saving anything.`,
      page: panel?.page ?? null,
    })
  }
  const missingPanels = (Object.keys(extraction.safety) as PanelKey[]).filter(
    (key) => key !== "overall" && extraction.safety[key] === null
  )
  if (missingPanels.length) {
    warnings.push({
      code: "panels_not_reported",
      severity: "info",
      message: `No pass/fail found for: ${missingPanels.map((k) => PANEL_LABEL[k].toLowerCase()).join(", ")}.`,
    })
  }
  const notTested = (Object.keys(extraction.safety) as PanelKey[]).filter(
    (key) => extraction.safety[key]?.result === "not_tested"
  )
  if (notTested.length) {
    warnings.push({
      code: "panels_not_tested",
      severity: "warning",
      message: `Marked not tested: ${notTested.map((k) => PANEL_LABEL[k].toLowerCase()).join(", ")}.`,
    })
  }

  if (extraction.multiple_samples) {
    warnings.push({
      code: "multiple_samples",
      severity: "warning",
      message: "The document reports more than one sample; only the first was read. Check the values belong to this product.",
    })
  }

  // ---- unit and potency ----------------------------------------------------
  const { unit, reason } = chooseUnit(extraction, product?.kind ?? null)
  const potencyNotes: string[] = []

  if (product && (product.kind.kind === "percent" || product.kind.kind === "mg")) {
    const coaUnit = PERCENT_CATEGORIES.includes(extraction.sample_category)
      ? "percent"
      : MG_CATEGORIES.includes(extraction.sample_category)
        ? "mg"
        : null
    if (coaUnit && coaUnit !== product.kind.kind) {
      warnings.push({
        code: "sample_type_mismatch",
        severity: "warning",
        message: `The COA is for a ${extraction.sample_type?.value ?? extraction.sample_category} sample, but this product is in ${product.kind.reason}. Check it is the right certificate.`,
        page: extraction.sample_type?.page ?? null,
      })
    }
  }

  if (unit === "percent") {
    const thc = potencyProposal(extraction, "thc_percentage", ["total_thc", "thc", "delta9_thc"], "percent", ["thc", "delta9_thc"], potencyNotes)
    const cbd = potencyProposal(extraction, "cbd_percentage", ["total_cbd", "cbd"], "percent", ["cbd"], potencyNotes)
    const total = potencyProposal(extraction, "total_cannabinoids_percentage", ["total_cannabinoids"], "percent", [], potencyNotes)
    for (const p of [thc, cbd, total]) {
      if (p) proposals.push(p)
    }
    if (!thc && hasBasis(extraction, ["total_thc", "thc", "delta9_thc"], ["mg_per_g"]) && !hasBasis(extraction, ["total_thc", "thc", "delta9_thc"], ["percent"])) {
      potencyNotes.push("The COA gives THC in mg/g only. The store keeps percent and the reader never converts units, so THC % was left empty.")
    }
    if (thc && typeof thc.value === "number" && ["flower", "pre_roll"].includes(extraction.sample_category) && thc.value > 40) {
      warnings.push({
        code: "unusually_high",
        severity: "warning",
        message: `THC ${thc.value}% is unusually high for flower. Check the reading against the certificate.`,
        page: thc.page,
      })
    }
  } else if (unit === "mg") {
    const order: PotencyKey[] = ["total_thc", "thc", "delta9_thc"]
    const thcUnit = potencyProposal(extraction, "thc_mg_per_unit", order, "mg_per_unit", ["thc", "delta9_thc"], potencyNotes)
    const thcTotal = potencyProposal(extraction, "thc_mg_total", order, "mg_per_package", ["thc", "delta9_thc"], potencyNotes)
    const cbdUnit = potencyProposal(extraction, "cbd_mg_per_unit", ["total_cbd", "cbd"], "mg_per_unit", ["cbd"], potencyNotes)
    const cbdTotal = potencyProposal(extraction, "cbd_mg_total", ["total_cbd", "cbd"], "mg_per_package", ["cbd"], potencyNotes)
    for (const p of [thcUnit, thcTotal, cbdUnit, cbdTotal]) {
      if (p) proposals.push(p)
    }
    if (!thcUnit && !thcTotal && hasBasis(extraction, order, ["mg_per_g", "percent"])) {
      potencyNotes.push(
        "The COA gives THC only per gram or in percent. Per-unit and per-package mg need the unit weight, which the reader never assumes, so they were left empty."
      )
    }
    if (["edible", "beverage"].includes(extraction.sample_category)) {
      if (thcUnit && typeof thcUnit.value === "number" && thcUnit.value > 10) {
        warnings.push({
          code: "unusually_high",
          severity: "warning",
          message: `THC ${thcUnit.value} mg per unit is above California's 10 mg per serving limit for edibles. Check the reading.`,
          page: thcUnit.page,
        })
      }
      if (thcTotal && typeof thcTotal.value === "number" && thcTotal.value > 100) {
        warnings.push({
          code: "unusually_high",
          severity: "warning",
          message: `THC ${thcTotal.value} mg per package is above California's 100 mg per package limit for edibles. Check the reading.`,
          page: thcTotal.page,
        })
      }
    }
  } else {
    potencyNotes.push("Could not tell whether this product uses percent or mg, so no potency was proposed. Set the potency unit by hand.")
  }

  const potencyProposed = proposals.some((p) => p.field !== "potency_unit")
  if (unit && potencyProposed && product?.state.potency_unit !== unit) {
    proposals.unshift({
      field: "potency_unit",
      value: unit,
      as_printed: "",
      source: `From ${reason}`,
      page: null,
      confidence: 1,
      preselect: true,
      notes: [],
      link: null,
    })
  }
  for (const note of potencyNotes) {
    warnings.push({ code: "potency_note", severity: "info", message: note })
  }

  // ---- terpenes ------------------------------------------------------------
  if (extraction.terpenes.length) {
    const terps = mapTerpenes(extraction.terpenes)
    if (terps.terms.length) {
      const minConfidence = Math.min(...terps.used.map((t) => t.confidence))
      const notes: string[] = [`Strongest first. ${terps.not_detected} terpene rows were not detected or below the limit and are left out.`]
      if (terps.unknown.length) {
        notes.push(`Not in the terpene list, left out: ${terps.unknown.join(", ")}.`)
      }
      if (terps.dropped.length) {
        notes.push(`Only the top ${MAX_TERPENES} are proposed; also detected: ${terps.dropped.join(", ")}.`)
      }
      if (minConfidence < PRESELECT_CONFIDENCE) {
        notes.push(`Low confidence on at least one row (${Math.round(minConfidence * 100)}%).`)
      }
      proposals.push({
        field: "terpenes",
        value: terps.terms,
        as_printed: terps.used.map((t) => `${t.name} ${t.as_printed}${t.unit ? ` ${t.unit}` : ""}`).join("; "),
        source: "Terpene panel",
        page: terps.used.find((t) => t.page !== null)?.page ?? null,
        confidence: minConfidence,
        preselect: minConfidence >= PRESELECT_CONFIDENCE,
        notes,
      })
    } else {
      warnings.push({
        code: "terpenes_none",
        severity: "info",
        message: terps.unknown.length
          ? `Detected terpenes are not in the terpene list: ${terps.unknown.join(", ")}. Add them by hand if wanted.`
          : "The terpene panel shows no detected terpenes.",
      })
    }
  }

  // ---- lab details -----------------------------------------------------------
  const labName = textProposal("lab_name", extraction.lab_name, "Testing laboratory", 120)
  if (labName) proposals.push(labName)
  const batch = textProposal("lab_batch_id", extraction.batch_id, "Batch / lot id", 80)
  if (batch) proposals.push(batch)

  const tested = extraction.date_tested
  const reported = extraction.date_reported
  let dateForAge: string | null = null
  if (tested?.iso) {
    dateForAge = tested.iso
    proposals.push({
      field: "lab_tested_at",
      value: tested.iso,
      as_printed: tested.as_printed,
      source: "Date tested",
      page: tested.page,
      confidence: tested.confidence,
      preselect: tested.confidence >= PRESELECT_CONFIDENCE,
      notes: tested.confidence < PRESELECT_CONFIDENCE ? ["Low confidence. Check it against the certificate."] : [],
    })
  } else if (tested && !tested.iso) {
    warnings.push({
      code: "date_ambiguous",
      severity: "warning",
      message: `The test date is printed as "${tested.as_printed}", which could not be read as a single calendar date. Enter it by hand.`,
      page: tested.page,
    })
  } else if (reported?.iso) {
    dateForAge = reported.iso
    proposals.push({
      field: "lab_tested_at",
      value: reported.iso,
      as_printed: reported.as_printed,
      source: "Report date (no test date printed)",
      page: reported.page,
      confidence: reported.confidence,
      preselect: false,
      notes: ["The COA prints no test date; this is the report date. Tick it only if that is acceptable."],
    })
  }
  if (dateForAge) {
    const age = monthsBetween(dateForAge, now)
    if (age >= STALE_AFTER_MONTHS) {
      warnings.push({
        code: "coa_stale",
        severity: "warning",
        message: `This certificate is from ${dateForAge}, more than ${STALE_AFTER_MONTHS} months ago. Ask the supplier for a current COA for this batch.`,
      })
    }
  }

  // coa_url: a public link printed on the COA first, then our stored copy.
  // A printed link is NEVER ticked by default: anyone can print any address
  // on a PDF, and the store would then send shoppers there. Staff see the
  // host, open it, and tick it themselves.
  const printedUrl = extraction.public_coa_url
  const printedOk = printedUrl ? parseCoaUrl(printedUrl.value).ok : false
  const printedHost = printedUrl && printedOk ? linkHost(printedUrl.value) : null
  if (printedUrl && printedOk && printedHost) {
    const known = isKnownLabHost(printedHost, options.known_lab_domains ?? [])
    proposals.push({
      field: "coa_url",
      value: printedUrl.value,
      as_printed: printedUrl.as_printed,
      source: "Web address printed on the COA",
      page: printedUrl.page,
      confidence: printedUrl.confidence,
      preselect: false,
      notes: [
        `Goes to ${printedHost}. Open the link, check it is the lab's own site and shows this certificate, then tick it to save.`,
      ],
      link: { host: printedHost, known_lab: known },
    })
    if (!known) {
      warnings.push({
        code: "coa_url_unknown_host",
        severity: "warning",
        message: `The web address printed on the certificate goes to ${printedHost}, which is not on the list of known lab websites (COA_KNOWN_LAB_DOMAINS). Shoppers would be sent there: open it and make sure it is the lab's own site before saving it.`,
        page: printedUrl.page,
      })
    }
  } else if (options.stored_file_url && parseCoaUrl(options.stored_file_url).ok) {
    proposals.push({
      field: "coa_url",
      value: options.stored_file_url,
      as_printed: "",
      source: "The uploaded file (stored copy)",
      page: null,
      confidence: 1,
      preselect: true,
      notes: [],
      link: null,
    })
  } else if (options.stored_file_url) {
    warnings.push({
      code: "coa_url_not_public",
      severity: "warning",
      message:
        "The certificate was stored, but the file store gives it a non-public address (local development storage), so the COA link was not set. Production needs a public file store (Cloudflare R2 is recommended; owner decision).",
    })
  }

  // ---- does this COA belong to this product? -------------------------------
  if (product && extraction.batch_id) {
    const coaBatch = normaliseBatchId(extraction.batch_id.value)
    const known = product.batch_ids.map(normaliseBatchId).filter(Boolean)
    if (coaBatch && known.length && !known.includes(coaBatch)) {
      warnings.push({
        code: "batch_mismatch",
        severity: "warning",
        message: `The COA batch "${extraction.batch_id.value}" differs from the batch on file for this product (${product.batch_ids.join(", ")}). Check it is the right certificate.`,
        page: extraction.batch_id.page,
      })
    }
  }
  if (product && extraction.sample_name) {
    const score = nameSimilarity(extraction.sample_name.value, product.title)
    if (score < NAME_MISMATCH_BELOW) {
      warnings.push({
        code: "sample_name_mismatch",
        severity: "warning",
        message: `The COA sample "${extraction.sample_name.value}" does not look like "${product.title}". Check it is the right certificate.`,
        page: extraction.sample_name.page,
      })
    }
  }

  if (extraction.notes) {
    warnings.push({ code: "model_notes", severity: "info", message: `Reader notes: ${extraction.notes}` })
  }

  return { unit, unit_reason: reason, proposals, warnings }
}
