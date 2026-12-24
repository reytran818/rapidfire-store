import type { KindInfo, LabMetaState, LabState } from "./types"

export type Completeness = {
  // False for products that are not consumables (merch, accessories).
  applicable: boolean
  score: number
  checks: {
    potency: boolean
    effects: boolean
    terpenes: boolean
    coa: boolean
  }
  missing: Array<"thc" | "effects" | "terpenes" | "coa">
  // True when the feelings on file are AI-suggested (not lab tested, not yet staff-entered). They are NOT counted as
  // effects: `checks.effects` is false and "effects" is in `missing` until staff enter or edit them.
  effects_ai_suggested: boolean
}

export type CompletenessOptions = {
  // The result of `isCoaBacked` (lib/lab-data/agent-signals.ts) for this product. Defaults to false: a link alone, or
  // numbers typed by hand or imported in bulk, never count as a certificate.
  coaBacked?: boolean
}

type CompletenessInput = Pick<LabState, "potency_unit" | "thc_percentage" | "thc_mg_per_unit" | "thc_mg_total" | "cbd_percentage" | "cbd_mg_per_unit" | "cbd_mg_total" | "effects" | "terpenes" | "coa_url" | "lab_tested_at"> &
  Partial<LabMetaState>

// The Convex import wrote thc_percentage = 0 on every product that had no
// value. A zero only counts as real data when it came with a lab record.
// Every cannabinoid number that counts as potency: CBD products (strain type "cbd") carry only the CBD fields.
export const POTENCY_NUMBER_FIELDS = [
  "thc_percentage",
  "thc_mg_per_unit",
  "thc_mg_total",
  "cbd_percentage",
  "cbd_mg_per_unit",
  "cbd_mg_total",
] as const

type PotencyNumbers = Partial<Pick<LabState, (typeof POTENCY_NUMBER_FIELDS)[number]>>

export function isPlaceholderZero(state: PotencyNumbers & Pick<LabState, "coa_url" | "lab_tested_at"> & Partial<LabMetaState>): boolean {
  const values = POTENCY_NUMBER_FIELDS.map((f) => state[f])
  const present = values.filter((v) => typeof v === "number") as number[]
  if (present.length === 0 || present.some((v) => v !== 0)) {
    return false
  }
  return !state.data_source && !state.coa_url && !state.lab_tested_at
}

export function computeCompleteness(
  state: CompletenessInput | null,
  kind: KindInfo,
  options: CompletenessOptions = {}
): Completeness {
  const applicable = kind.kind !== "none"
  const empty: Completeness["checks"] = {
    potency: false,
    effects: false,
    terpenes: false,
    coa: false,
  }
  if (!state) {
    return {
      applicable,
      score: 0,
      checks: empty,
      missing: applicable ? ["thc", "effects", "terpenes", "coa"] : [],
      effects_ai_suggested: false,
    }
  }
  const hasThc =
    POTENCY_NUMBER_FIELDS.some((f) => typeof state[f] === "number") && !isPlaceholderZero(state)
  const hasEffects = Array.isArray(state.effects) && state.effects.length > 0
  const aiSuggested = hasEffects && state.effects_source === "ai_suggested"
  const checks = {
    potency: hasThc,
    effects: hasEffects && !aiSuggested,
    terpenes: Array.isArray(state.terpenes) && state.terpenes.length > 0,
    coa: options.coaBacked === true,
  }
  const done = Object.values(checks).filter(Boolean).length
  const missing: Completeness["missing"] = []
  if (!checks.potency) missing.push("thc")
  if (!checks.effects) missing.push("effects")
  if (!checks.terpenes) missing.push("terpenes")
  if (!checks.coa) missing.push("coa")
  return {
    applicable,
    score: Math.round((done / 4) * 100),
    checks,
    missing: applicable ? missing : [],
    effects_ai_suggested: aiSuggested,
  }
}
