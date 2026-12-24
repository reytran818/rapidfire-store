// What the generic activity log is allowed to keep about an admin request. Request bodies are never stored: only
// the NAMES of the fields that were sent and, for a short allow-list of harmless keys, their value (a status word,
// a number, a flag). Free text (notes, reasons, names, emails, addresses, codes typed by people) is never copied,
// and routes that carry credentials (users, invites, API keys) keep field names only.

const SAFE_VALUE_KEYS = new Set([
  "status",
  "amount",
  "amount_received",
  "currency_code",
  "quantity",
  "value",
  "percentage",
  "is_disabled",
  "is_default",
  "type",
  "starts_at",
  "ends_at",
  "role",
  "handle",
  "method",
  "enabled",
  "program_enabled",
  "no_notification",
  "location_id",
  "region_id",
  "delta",
  "points",
  "amount_cents",
  "amount_minor",
  "action",
  "flag",
  "target_type",
])

// /admin/costs/operating holds what people are paid: the activity log (visible to more roles) keeps field names only.
const NAMES_ONLY_PATHS = [/^\/admin\/(users|invites|api-keys|auth|uploads|stores|notifications)(\/|$)/, /^\/admin\/staff\/(notes|flags)/, /^\/admin\/costs\/operating(\/|$)/]
const SECRETISH_KEY = /pass|secret|token|key|auth|email|phone|address|name|dob|birth|note|reason|message|body|comment|payload|metadata/i

export type BodySummary = {
  fields: string[]
  values: Record<string, string | number | boolean | null>
}

function cleanKey(key: string): string {
  return key.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40)
}

function safeValue(value: unknown): string | number | boolean | null | undefined {
  if (value === null) {
    return null
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined
  }
  if (typeof value === "boolean") {
    return value
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    // Short single tokens only: no spaces (free text), no "@" (emails), no long strings
    if (trimmed.length > 0 && trimmed.length <= 40 && !/[\s@]/.test(trimmed)) {
      return trimmed
    }
  }
  return undefined
}

export function summarizeBody(body: unknown, path: string): BodySummary {
  const out: BodySummary = { fields: [], values: {} }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return out
  }
  const namesOnly = NAMES_ONLY_PATHS.some((re) => re.test(path))
  for (const [rawKey, value] of Object.entries(body as Record<string, unknown>).slice(0, 30)) {
    const key = cleanKey(rawKey)
    if (!key) {
      continue
    }
    out.fields.push(key)
    if (namesOnly || !SAFE_VALUE_KEYS.has(key) || SECRETISH_KEY.test(key)) {
      continue
    }
    const safe = safeValue(value)
    if (safe !== undefined) {
      out.values[key] = safe
    }
  }
  return out
}

const AMOUNT_KEYS_DEFAULT = ["amount_received", "amount", "delta", "points", "amount_cents", "amount_minor"] as const

/** A money amount in major units from a request body, or null. `amount_cents` is divided by 100. */
export function amountFromBody(body: unknown, keys: readonly string[] = AMOUNT_KEYS_DEFAULT): number | null {
  if (!body || typeof body !== "object") {
    return null
  }
  for (const key of keys) {
    const raw = (body as Record<string, unknown>)[key]
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^-?\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN
    if (Number.isFinite(n)) {
      // *_cents and *_minor (OctoSwitch) are minor units: 1250 is $12.50
      const major = key.endsWith("_cents") || key.endsWith("_minor") ? n / 100 : n
      return Math.abs(Math.round(major * 100) / 100)
    }
  }
  return null
}

export function amountFromPath(json: unknown, path: readonly string[]): number | null {
  let cursor: unknown = json
  for (const step of path) {
    if (!cursor || typeof cursor !== "object") {
      return null
    }
    cursor = (cursor as Record<string, unknown>)[step]
  }
  const n = typeof cursor === "number" ? cursor : typeof cursor === "string" ? Number(cursor) : NaN
  return Number.isFinite(n) ? Math.abs(Math.round(n * 100) / 100) : null
}

/** One line for the Activity page. Never longer than 300 characters. */
export function describe(input: {
  action: string
  outcome: string
  summary: BodySummary
  extra?: string
}): string {
  const parts: string[] = []
  const values = Object.entries(input.summary.values).map(([k, v]) => `${k}=${v}`)
  if (values.length) {
    parts.push(values.join(", "))
  }
  const rest = input.summary.fields.filter((f) => !(f in input.summary.values))
  if (rest.length) {
    parts.push(`fields: ${rest.join(", ")}`)
  }
  if (input.extra) {
    parts.push(input.extra)
  }
  return parts.join("; ").slice(0, 300)
}

/** Keeps `changes` small enough to store: over the limit it is replaced by a marker. */
export function capChanges(changes: Record<string, unknown> | null | undefined, limit = 2000): Record<string, unknown> | null {
  if (!changes) {
    return null
  }
  try {
    return JSON.stringify(changes).length <= limit ? changes : { truncated: true }
  } catch {
    return { truncated: true }
  }
}
