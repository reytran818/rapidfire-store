import {
  FIELD_KIND,
  LAB_FIELDS,
  emptyLabState,
  type LabField,
  type LabMetaState,
  type LabState,
  type LabValue,
} from "./types"

// Columns of strain_profile that predate the lab fields. A profile that holds
// any of them is not safe to delete on rollback.
const NON_LAB_COLUMNS: Array<{ column: string; empty: (v: unknown) => boolean }> = [
  { column: "lineage", empty: isEmptyScalar },
  { column: "tier", empty: isEmptyScalar },
  { column: "base", empty: isEmptyScalar },
  { column: "subcategory", empty: isEmptyScalar },
  { column: "potency_level", empty: isEmptyScalar },
  { column: "potency_profile", empty: isEmptyScalar },
  { column: "consumption", empty: isEmptyScalar },
  { column: "flavor_notes", empty: isEmptyList },
  { column: "brands", empty: isEmptyList },
  { column: "brand_collaborators", empty: isEmptyList },
  { column: "rating", empty: isEmptyScalar },
  { column: "nose_rating", empty: isEmptyScalar },
  { column: "limited", empty: isFalse },
  { column: "featured", empty: isFalse },
  { column: "on_sale", empty: isFalse },
  { column: "eligible_for_rewards", empty: isFalse },
  { column: "eligible_for_deals", empty: isFalse },
  { column: "is_vip_exclusive", empty: isFalse },
  { column: "batch_id", empty: isEmptyScalar },
  { column: "legacy_id", empty: isEmptyScalar },
]

function isEmptyScalar(v: unknown) {
  return v === null || v === undefined || v === ""
}
function isEmptyList(v: unknown) {
  return !Array.isArray(v) || v.length === 0
}
function isFalse(v: unknown) {
  return !v
}

type ProfileRow = Record<string, unknown> | null | undefined

export function isoDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") {
    return null
  }
  const date = value instanceof Date ? value : new Date(String(value))
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return date.toISOString().slice(0, 10)
}

export function profileToState(profile: ProfileRow): LabState {
  const state = emptyLabState()
  if (!profile) {
    return state
  }
  for (const field of LAB_FIELDS) {
    const raw = profile[field]
    switch (FIELD_KIND[field]) {
      case "list":
        state[field] = Array.isArray(raw) ? (raw as string[]) : []
        break
      case "percent":
      case "mg":
        state[field] = typeof raw === "number" ? raw : raw == null ? null : Number(raw)
        break
      case "date":
        state[field] = isoDate(raw)
        break
      default:
        state[field] = typeof raw === "string" && raw !== "" ? raw : null
    }
  }
  return state
}

export function profileToMeta(profile: ProfileRow): LabMetaState {
  const stamp = profile?.lab_updated_at
  return {
    ...(profile?.effects_source ? {
      effects_source: String(profile.effects_source),
      effects_suggested_at: profile.effects_suggested_at instanceof Date ? profile.effects_suggested_at.toISOString() : profile.effects_suggested_at ? new Date(String(profile.effects_suggested_at)).toISOString() : null,
      effects_model: typeof profile.effects_model === "string" ? profile.effects_model : null,
    } : {}),
    data_source: (profile?.data_source as string | null) ?? null,
    updated_by: (profile?.updated_by as string | null) ?? null,
    lab_updated_at:
      stamp instanceof Date
        ? stamp.toISOString()
        : typeof stamp === "string"
          ? new Date(stamp).toISOString()
          : null,
  }
}

export function onlyLabData(profile: ProfileRow): boolean {
  if (!profile) {
    return true
  }
  return NON_LAB_COLUMNS.every(({ column, empty }) => empty(profile[column]))
}

// Converts state-form values (ISO date strings, null lists) into what the
// strain service stores.
export function toDbValues(
  values: Partial<Record<string, LabValue | string | null>>
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (key === "lab_tested_at") {
      out[key] = typeof value === "string" && value ? new Date(`${value.slice(0, 10)}T00:00:00.000Z`) : null
    } else if (key === "lab_updated_at" || key === "effects_suggested_at") {
      out[key] = typeof value === "string" && value ? new Date(value) : null
    } else if (FIELD_KIND[key as LabField] === "list") {
      out[key] = Array.isArray(value) ? value : []
    } else {
      out[key] = value ?? null
    }
  }
  return out
}
