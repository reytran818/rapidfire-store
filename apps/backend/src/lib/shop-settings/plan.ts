// Pure planning of one save (unit tested): which keys, which values, which versions. No database, no Medusa.
import { settingDef, validateValue, keysOfGroup, normaliseDashboardBlocks, type SettingGroup } from "./definitions"
import type { StoredRow } from "./snapshot"

export type SaveBody = {
  changes?: Array<{ key: string; value: unknown; version: number }>
  resets?: Array<{ key: string; version: number }>
}

export type Write = { kind: "save"; key: string; value: unknown; previous: unknown; expectedVersion: number }
export type Reset = { kind: "reset"; key: string; expectedVersion: number }

export type Plan =
  | { ok: false; status: 400 | 409; errors: string[]; conflicts?: string[] }
  | { ok: true; steps: Array<Write | Reset> }

/** Keys whose old value must not surprise orders already waiting: the plan keeps a history, never just deletes. */
const KEEP_HISTORY = new Set(["orders.cashapp_auto_cancel_hours", "orders.cashapp_reported_grace_hours"])
const HISTORY_DAYS = 31

export function planSave(
  group: SettingGroup,
  body: unknown,
  rows: ReadonlyMap<string, StoredRow>,
  /** The value that applies without a stored row (server value, else default), per key. */
  fallback: (key: string) => unknown,
  now: Date = new Date()
): Plan {
  const errors: string[] = []
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, status: 400, errors: ["The request must be an object."] }
  const input = body as SaveBody
  const extra = Object.keys(input).filter((k) => k !== "changes" && k !== "resets")
  if (extra.length) return { ok: false, status: 400, errors: [`Unknown field "${extra[0].slice(0, 30)}".`] }
  const changes = input.changes ?? []
  const resets = input.resets ?? []
  if (!Array.isArray(changes) || !Array.isArray(resets)) return { ok: false, status: 400, errors: ["changes and resets must be lists."] }
  if (changes.length + resets.length === 0) return { ok: false, status: 400, errors: ["Nothing to save."] }
  if (changes.length + resets.length > 40) return { ok: false, status: 400, errors: ["Too many changes at once."] }

  const allowed = new Set(keysOfGroup(group).map((d) => d.key))
  const seen = new Set<string>()
  const steps: Array<Write | Reset> = []
  const conflicts: string[] = []

  const known = (key: unknown): key is string => {
    if (typeof key !== "string" || !settingDef(key) || !allowed.has(key)) {
      errors.push(`"${String(key).slice(0, 40)}" is not a setting in this group.`)
      return false
    }
    if (seen.has(key)) {
      errors.push(`${key} appears twice.`)
      return false
    }
    seen.add(key)
    return true
  }
  const versionOk = (key: string, version: unknown): version is number => {
    if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
      errors.push(`${key}: the version is missing. Reload the page and try again.`)
      return false
    }
    if ((rows.get(key)?.version ?? 0) !== version) {
      conflicts.push(key)
      return false
    }
    return true
  }
  const previousFor = (key: string, row: StoredRow | undefined): unknown => {
    const old = row ? row.value : fallback(key)
    if (!KEEP_HISTORY.has(key) || typeof old !== "number") return old
    // Keep the longest value still in play: waiting orders can be up to 30 days old.
    const recent = row && typeof row.previous === "number" && now.getTime() - new Date(row.changed_at).getTime() < HISTORY_DAYS * 86_400_000
    return recent ? Math.max(old, row.previous as number) : old
  }

  for (const change of changes) {
    if (typeof change !== "object" || change === null) { errors.push("A change is not an object."); continue }
    const { key, value, version } = change as { key: unknown; value: unknown; version: unknown }
    if (!known(key)) continue
    const def = settingDef(key)!
    const checked = validateValue(def, value)
    if (!checked.ok) { errors.push(checked.error); continue }
    let final = checked.value
    if (key === "dashboard.blocks") final = normaliseDashboardBlocks(final as string[])
    if (!versionOk(key, version)) continue
    const row = rows.get(key)
    steps.push({ kind: "save", key, value: final, previous: previousFor(key, row), expectedVersion: row?.version ?? 0 })
  }
  for (const reset of resets) {
    if (typeof reset !== "object" || reset === null) { errors.push("A reset is not an object."); continue }
    const { key, version } = reset as { key: unknown; version: unknown }
    if (!known(key)) continue
    if (!versionOk(key, version)) continue
    const row = rows.get(key)
    if (!row) { errors.push(`${key}: already on the server value.`); continue }
    if (KEEP_HISTORY.has(key)) {
      // Going back to the server value is a save of that value, so waiting orders keep the longer time.
      steps.push({ kind: "save", key, value: fallback(key), previous: previousFor(key, row), expectedVersion: row.version })
    } else {
      steps.push({ kind: "reset", key, expectedVersion: row.version })
    }
  }

  if (errors.length) return { ok: false, status: 400, errors }
  if (conflicts.length) return { ok: false, status: 409, errors: ["Someone else changed this since you opened it. Reload to see their change, then make yours again."], conflicts }
  return { ok: true, steps }
}
