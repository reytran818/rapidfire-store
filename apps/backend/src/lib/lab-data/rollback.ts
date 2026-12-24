import { valuesEqual } from "./diff"
import {
  LAB_FIELDS,
  META_FIELDS,
  FIELD_KIND,
  type LabField,
  type LabMetaField,
  type LabMetaState,
  type LabState,
  type LabValue,
} from "./types"

// What Apply recorded for one product, in "state" form: lists are [], dates
// are YYYY-MM-DD strings, unknown is null. `before` / `after` only hold the
// fields the import touched (plus the bookkeeping columns).
export type AppliedChange = {
  product_id: string
  strain_profile_id: string
  created: boolean
  row?: number
  before: Partial<Record<LabField, LabValue>> & Partial<Record<LabMetaField, string | null>>
  after: Partial<Record<LabField, LabValue>> & Partial<Record<LabMetaField, string | null>>
}

export type CurrentProfile = {
  state: LabState
  meta: LabMetaState
  // True when the legacy (non-lab) columns hold nothing a delete would lose.
  only_lab_data: boolean
}

export type RollbackAction =
  | {
      kind: "restore"
      product_id: string
      strain_profile_id: string
      set: Record<string, LabValue>
      restored: string[]
      conflicts: string[]
    }
  | {
      kind: "delete_profile"
      product_id: string
      strain_profile_id: string
      restored: string[]
      conflicts: string[]
    }
  | {
      kind: "skip"
      product_id: string
      strain_profile_id: string
      reason: string
      restored: string[]
      conflicts: string[]
    }

function emptyValue(field: LabField): LabValue {
  return FIELD_KIND[field] === "list" ? [] : null
}

// Decides how to undo an import without clobbering later edits: a field goes
// back to its old value only if it still holds what the import wrote.
export function planRollback(
  changes: AppliedChange[],
  current: Map<string, CurrentProfile | null>
): RollbackAction[] {
  return changes.map((change): RollbackAction => {
    const profile = current.get(change.strain_profile_id) ?? null
    if (!profile) {
      return {
        kind: "skip",
        product_id: change.product_id,
        strain_profile_id: change.strain_profile_id,
        reason: "The lab profile no longer exists.",
        restored: [],
        conflicts: [],
      }
    }
    const feelingsMeta: LabMetaField[] = ["effects_source", "effects_suggested_at", "effects_model"]
    const feelingsUntouched = feelingsMeta.every((field) => field in change.after ? (profile.meta[field] ?? null) === change.after[field] : true)
    const touched = LAB_FIELDS.filter((field) => field in change.after)
    const restored: LabField[] = []
    const conflicts: LabField[] = []
    const set: Record<string, LabValue> = {}
    for (const field of touched) {
      if (valuesEqual(profile.state[field], change.after[field]) && (field !== "effects" || feelingsUntouched)) {
        restored.push(field)
        set[field] = change.before[field] ?? emptyValue(field)
      } else {
        conflicts.push(field)
      }
    }

    if (restored.length > 0) {
      const labMeta = META_FIELDS.filter((field) => !feelingsMeta.includes(field))
      const restoreMeta = (fields: LabMetaField[]) => {
        const untouched = fields.every((field) =>
          field in change.after ? (profile.meta[field] ?? null) === change.after[field] : true
        )
        if (untouched) {
          for (const field of fields) {
            if (field in change.before) set[field] = change.before[field] ?? null
          }
        }
      }
      restoreMeta(labMeta)
      // Feelings and their provenance move together. An unrelated lab edit
      // must not turn restored AI guesses into staff-entered values.
      if (restored.includes("effects")) restoreMeta(feelingsMeta)
    }

    if (change.created && conflicts.length === 0 && profile.only_lab_data) {
      const leftover = LAB_FIELDS.filter(
        (field) => !touched.includes(field) && !valuesEqual(profile.state[field], emptyValue(field))
      )
      if (leftover.length === 0) {
        return {
          kind: "delete_profile",
          product_id: change.product_id,
          strain_profile_id: change.strain_profile_id,
          restored: restored as string[],
          conflicts: [],
        }
      }
    }

    if (restored.length === 0) {
      return {
        kind: "skip",
        product_id: change.product_id,
        strain_profile_id: change.strain_profile_id,
        reason:
          conflicts.length > 0
            ? "Edited since the import; nothing was changed."
            : "Nothing to restore.",
        restored: [],
        conflicts: conflicts as string[],
      }
    }
    return {
      kind: "restore",
      product_id: change.product_id,
      strain_profile_id: change.strain_profile_id,
      set,
      restored: restored as string[],
      conflicts: conflicts as string[],
    }
  })
}
