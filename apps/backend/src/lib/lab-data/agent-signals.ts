import { isPlaceholderZero } from "./completeness"
import { MG_FIELDS, PERCENT_FIELDS, type DataSource, type LabField, type LabMetaState, type LabState } from "./types"

// Unambiguous signals for read-only callers (the order-desk agent) that quote lab data.
// Pure: no Medusa, no database.

/**
 * True only when a real certificate stands behind the numbers: the AI reader saved them
 * (data_source coa_ai), a certificate reading was applied and no later hand or bulk edit changed the potency numbers or the certificate link, date, batch or lab name, or the product
 * has BOTH a certificate link and a test date. A link alone, or numbers typed by hand or
 * imported in bulk, are not proof, and a hand edit or bulk import written after either path ends it.
 */
export function isCoaBacked(input: {
  state: Pick<LabState, "coa_url" | "lab_tested_at">
  meta: Partial<LabMetaState>
  appliedExtraction: boolean
}): boolean {
  const source = input.meta.data_source
  if (source === "coa_ai") {
    return true
  }
  // Every hand edit or bulk import stamps data_source, and no stored timestamp says whether the numbers
  // or the certificate evidence came first (lab_tested_at is the test date, not the write time), so a
  // manual or bulk last write means the numbers cannot be proven certified by either path below.
  if (source === "manual" || source === "bulk_upload") {
    return false
  }
  if (input.appliedExtraction) {
    return true
  }
  const url = typeof input.state.coa_url === "string" ? input.state.coa_url.trim() : ""
  const tested = typeof input.state.lab_tested_at === "string" ? input.state.lab_tested_at.trim() : ""
  return url.length > 0 && tested.length > 0
}

const POTENCY_FIELDS: readonly LabField[] = ["potency_unit", ...PERCENT_FIELDS, ...MG_FIELDS]

/**
 * Fields that say WHICH numbers stand behind the product and which certificate they came from: the potency numbers
 * and the certificate's identity (link, test date, batch, lab). Whoever writes any of them owns the provenance.
 */
export const CERTIFICATE_EVIDENCE_FIELDS: readonly LabField[] = [
  ...POTENCY_FIELDS,
  "coa_url",
  "lab_tested_at",
  "lab_batch_id",
  "lab_name",
]

const POTENCY_NUMBERS: readonly LabField[] = [...PERCENT_FIELDS, ...MG_FIELDS]

/** The potency numbers a profile holds now (the old import's placeholder zero is not a stored number). */
export function storedPotencyFields(state: LabState, meta: Partial<LabMetaState>): LabField[] {
  if (isPlaceholderZero({ ...state, ...meta })) return []
  return POTENCY_NUMBERS.filter((f) => typeof (state as Record<string, unknown>)[f] === "number")
}

/**
 * The data_source to store after an edit. It records who wrote the potency numbers and the certificate identity, so
 * an edit that changes any of them restamps it; a terpene, strain type or feelings fix leaves it alone.
 *
 * data_source is one column, so a certificate reading (writer coa_ai) may take over a profile that is not already
 * coa_ai, or replace the certificate identity on an already certified profile, only when the apply carries potency
 * numbers AND covers every potency number the profile holds. Otherwise
 * some stored number was never checked against the certificate: a changed evidence field then stamps manual, and
 * an unchanged one leaves the source alone. Identity fields (link, date, batch, lab) never certify on their own.
 */
export function resolveDataSource(
  current: string | null | undefined,
  writer: DataSource,
  changedFields: readonly LabField[],
  requestedFields: readonly LabField[] = [],
  storedPotency: readonly LabField[] = []
): string | null {
  const changedEvidence = changedFields.some((f) => CERTIFICATE_EVIDENCE_FIELDS.includes(f))
  const changedIdentity = changedFields.some((f) => CERTIFICATE_EVIDENCE_FIELDS.includes(f) && !POTENCY_FIELDS.includes(f))
  if (writer === "coa_ai" && (current !== "coa_ai" || changedIdentity)) {
    const covered = new Set<LabField>([...changedFields, ...requestedFields])
    const carriesNumbers = POTENCY_NUMBERS.some((f) => covered.has(f))
    if (carriesNumbers && storedPotency.every((f) => covered.has(f))) return "coa_ai"
    return changedEvidence ? "manual" : (current ?? null)
  }
  return changedEvidence ? writer : (current ?? null)
}

/** True when this write changes data_source. */
export function shouldRestampDataSource(
  current: string | null | undefined,
  writer: DataSource,
  changedFields: readonly LabField[],
  requestedFields: readonly LabField[] = [],
  storedPotency: readonly LabField[] = []
): boolean {
  return resolveDataSource(current, writer, changedFields, requestedFields, storedPotency) !== (current ?? null)
}

export function dataSourceAfterEdit(
  current: string | null | undefined,
  writer: DataSource,
  changedFields: readonly LabField[],
  requestedFields: readonly LabField[] = [],
  storedPotency: readonly LabField[] = []
): string | null {
  return resolveDataSource(current, writer, changedFields, requestedFields, storedPotency)
}

export type EffectsSource = "staff" | "ai_suggested"

/** `staff` unless the stored value is exactly `ai_suggested`, so an absent value is never ambiguous. */
export function effectsSourceOf(meta: Partial<LabMetaState>): EffectsSource {
  return meta.effects_source === "ai_suggested" ? "ai_suggested" : "staff"
}

/** The wording the storefront shows next to AI-suggested feelings. Staff-entered feelings carry none. */
export function effectsNote(source: EffectsSource): string | null {
  return source === "ai_suggested" ? "Typical for this strain type. Not lab tested." : null
}

/** The potency in `lab` is the 0 the old import wrote on every product with no value: it must not be quoted. */
export function isPlaceholderPotency(state: LabState, meta: Partial<LabMetaState>): boolean {
  return isPlaceholderZero({ ...state, ...meta })
}

/** Age is informational, not a freshness approval. Unknown, invalid or future test dates stay unknown. */
export function coaAgeDays(testedAt: string | null | undefined, now = new Date()): number | null {
  if (!testedAt || !/^\d{4}-\d{2}-\d{2}$/.test(testedAt)) return null
  const tested = new Date(`${testedAt}T00:00:00Z`)
  const age = now.getTime() - tested.getTime()
  if (!Number.isFinite(age) || age < 0 || tested.toISOString().slice(0, 10) !== testedAt) return null
  return Math.floor(age / 86_400_000)
}
