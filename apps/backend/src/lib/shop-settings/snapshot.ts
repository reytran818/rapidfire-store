// The in-process copy of the stored settings. Sync code (email config, Cash App config) reads it without a database
// round trip; a refresh timer (and every save in this process) keeps it current, so a change reaches both server
// processes within REFRESH_MS. An empty or broken snapshot means "no stored value": the server value applies, so a
// missing table or row can never stop an order, a payment or a password reset.
import { settingDef, validateValue, type SettingDef } from "./definitions"

export const REFRESH_MS = 15_000

export type StoredRow = {
  key: string
  value: unknown
  previous: unknown
  version: number
  changed_at: string
  updated_by: string | null
}

let rows = new Map<string, StoredRow>()
const warned = new Set<string>()
let timer: ReturnType<typeof setInterval> | null = null
let failureLogged = false

type Log = { warn?: (m: string) => void }

export function setSnapshot(list: StoredRow[], logger?: Log): void {
  const next = new Map<string, StoredRow>()
  for (const row of list) {
    const def = settingDef(row.key)
    if (!def) {
      warnOnce(logger, `unknown:${row.key}`, `[shop-settings] ignoring a stored row with an unknown key`)
      continue
    }
    const checked = validateValue(def, row.value)
    if (!checked.ok) {
      warnOnce(logger, `invalid:${row.key}`, `[shop-settings] ignoring the stored value of ${row.key}: ${checked.error}`)
      continue
    }
    next.set(row.key, { ...row, value: checked.value })
  }
  rows = next
}

function warnOnce(logger: Log | undefined, id: string, message: string) {
  if (warned.has(id)) return
  warned.add(id)
  logger?.warn?.(message)
}

export function clearSnapshot(): void {
  rows = new Map()
  warned.clear()
  failureLogged = false
}

/** The stored value, or undefined when staff never changed it (or the row is unusable). */
export function stored<T = unknown>(key: string): T | undefined {
  return rows.get(key)?.value as T | undefined
}

export function storedRow(key: string): StoredRow | undefined {
  return rows.get(key)
}

/** Keeps the snapshot fresh. Safe to call more than once; the timer never keeps a process alive. */
export function startRefresh(load: () => Promise<StoredRow[]>, logger?: Log & { error?: (m: string) => void }): () => Promise<void> {
  const run = async () => {
    try {
      setSnapshot(await load(), logger)
      failureLogged = false
    } catch (error) {
      if (!failureLogged) {
        failureLogged = true
        logger?.warn?.(`[shop-settings] could not read the stored settings; the server values apply (${(error as Error)?.name ?? "error"})`)
      }
    }
  }
  if (!timer) {
    timer = setInterval(() => void run(), REFRESH_MS)
    timer.unref?.()
  }
  return run
}

/** Parses a server variable the way the setting's kind reads it; undefined when unset or unusable. */
export function parseEnv(def: SettingDef, env: Record<string, string | undefined>): unknown {
  const raw = def.env ? env[def.env]?.trim() : undefined
  if (!raw) return undefined
  let value: unknown = raw
  switch (def.kind) {
    case "boolean": value = /^(1|true|yes|on)$/i.test(raw); break
    case "integer":
    case "number": value = Number(raw); break
    case "email_list": value = raw.split(/[,;\s]+/).filter(Boolean); break
    case "text":
    case "email": value = raw; break
    default: return undefined
  }
  const checked = validateValue(def, value)
  return checked.ok ? checked.value : undefined
}

export type Resolved = { value: unknown; source: "stored" | "server" | "default" }

/** stored value, else today's server value, else the default. */
export function resolveSetting(key: string, env: Record<string, string | undefined> = process.env): Resolved {
  const def = settingDef(key)
  if (!def) throw new Error(`unknown setting ${key}`)
  const own = stored(key)
  if (own !== undefined) return { value: own, source: "stored" }
  const fromEnv = parseEnv(def, env)
  if (fromEnv !== undefined) return { value: fromEnv, source: "server" }
  return { value: def.default, source: "default" }
}
