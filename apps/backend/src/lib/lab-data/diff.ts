import {
  FIELD_KIND,
  LAB_FIELDS,
  type FieldChange,
  type LabField,
  type LabPatch,
  type LabState,
  type LabValue,
} from "./types"

export function valuesEqual(a: LabValue | undefined, b: LabValue | undefined): boolean {
  const left = a === undefined ? null : a
  const right = b === undefined ? null : b
  if (Array.isArray(left) || Array.isArray(right)) {
    const l = Array.isArray(left) ? left : []
    const r = Array.isArray(right) ? right : []
    return l.length === r.length && l.every((item, index) => item === r[index])
  }
  return left === right
}

function empty(field: LabField): LabValue {
  return FIELD_KIND[field] === "list" ? [] : null
}

// Compares a patch with what is stored. Only fields whose value would
// actually change are returned, so re-uploading the same file is a no-op.
export function buildChanges(before: LabState, patch: LabPatch): FieldChange[] {
  const changes: FieldChange[] = []
  for (const field of LAB_FIELDS) {
    if (patch[field] === undefined) {
      continue
    }
    const wanted = patch[field] === null ? empty(field) : (patch[field] as LabValue)
    const current = before[field] ?? empty(field)
    if (valuesEqual(current, wanted)) {
      continue
    }
    changes.push({
      field,
      before: current,
      after: wanted,
      action: patch[field] === null ? "clear" : "set",
    })
  }
  return changes
}

export function changesToPatch(changes: FieldChange[]): LabPatch {
  const patch: LabPatch = {}
  for (const change of changes) {
    patch[change.field] = change.action === "clear" ? null : change.after
  }
  return patch
}

export function applyChanges(state: LabState, changes: FieldChange[]): LabState {
  const next: LabState = { ...state }
  for (const change of changes) {
    next[change.field] = change.after
  }
  return next
}
