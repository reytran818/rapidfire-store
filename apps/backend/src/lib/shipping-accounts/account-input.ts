// Validation of a shipping account as staff type it. The store keeps a title, carrier, nickname, a short reference
// (the last 4 digits or an internal label), status and notes. It NEVER keeps carrier passwords, API keys or full
// account numbers: any text that looks like one is refused, never stored.

export const ACCOUNT_STATUSES = ["active", "paused", "retired"] as const
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number]

export const SECRET_REFUSAL =
  "Do not store carrier passwords, API keys or full account numbers here. Use only the last 4 digits or an internal label."

export type AccountInput = {
  title: string
  carrier: string
  nickname: string | null
  reference: string | null
  notes: string | null
  status: AccountStatus
}

type Result<T> = { ok: true; value: T } | { ok: false; message: string }

const FIELDS = ["title", "carrier", "nickname", "reference", "notes", "status"] as const
const LIMITS: Record<(typeof FIELDS)[number], number> = { title: 80, carrier: 40, nickname: 80, reference: 40, notes: 1000, status: 10 }

// Six or more digits in a row, allowing spaces or dashes between them, is treated as an account or card number.
const LONG_NUMBER = /\d(?:[\s-]?\d){5,}/
// Words that introduce a credential.
const CREDENTIAL_WORDS = /\b(pass(word|wd|code|phrase)?|pwd?|pin|secret|token|api[\s_-]?key|apikey|access[\s_-]?key|client[\s_-]?secret|login|username|credentials?)\b/i
// Common key shapes: sk_live_..., pk_..., AKIA..., and any 20+ character run of letters and digits mixed together.
const KEY_SHAPES = /\b(sk|pk|rk)_[a-z0-9_]{8,}|\bAKIA[A-Z0-9]{8,}|\b(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9_]{20,}\b/

export function looksSecret(text: string): boolean {
  return LONG_NUMBER.test(text) || CREDENTIAL_WORDS.test(text) || KEY_SHAPES.test(text)
}

function clean(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== "string") return null
  const trimmed = value.trim().replace(/\s+/g, " ")
  return trimmed ? trimmed : null
}

/** "...1234" or "x1234" or "1234" is kept as "1234"; anything else is an internal label. */
function cleanReference(value: string | null): string | null {
  if (!value) return null
  const lastFour = value.match(/^(?:\.{2,3}|x+|\*+|ending\s+)?(\d{4})$/i)
  return lastFour ? lastFour[1] : value
}

export function parseAccountInput(body: unknown, mode: "create"): Result<AccountInput>
export function parseAccountInput(body: unknown, mode: "update"): Result<Partial<AccountInput>>
export function parseAccountInput(body: unknown, mode: "create" | "update"): Result<AccountInput | Partial<AccountInput>> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, message: "Send the account as an object." }
  const input = body as Record<string, unknown>
  const unknown = Object.keys(input).filter((k) => !(FIELDS as readonly string[]).includes(k))
  if (unknown.length) return { ok: false, message: `Unknown field: ${unknown.join(", ")}. ${SECRET_REFUSAL}` }
  const out: Partial<AccountInput> = {}
  for (const field of FIELDS) {
    if (!(field in input)) continue
    const raw = input[field]
    if (raw !== null && raw !== undefined && typeof raw !== "string") return { ok: false, message: `${field} must be text.` }
    const value = clean(raw)
    if (value && value.length > LIMITS[field]) {
      return field === "reference" ? { ok: false, message: SECRET_REFUSAL } : { ok: false, message: `${field} is too long (at most ${LIMITS[field]} characters).` }
    }
    if (value && field !== "status" && looksSecret(value)) return { ok: false, message: SECRET_REFUSAL }
    if (field === "status") {
      if (value === null) continue
      if (!(ACCOUNT_STATUSES as readonly string[]).includes(value)) return { ok: false, message: "status must be active, paused or retired." }
      out.status = value as AccountStatus
    } else if (field === "reference") {
      out.reference = cleanReference(value)
    } else if (field === "title" || field === "carrier") {
      if (!value) return { ok: false, message: `A ${field} is required.` }
      out[field] = value
    } else {
      out[field] = value
    }
  }
  if (mode === "update") return { ok: true, value: out }
  if (!out.title) return { ok: false, message: "A title is required." }
  if (!out.carrier) return { ok: false, message: "A carrier is required." }
  return {
    ok: true,
    value: { title: out.title, carrier: out.carrier, nickname: out.nickname ?? null, reference: out.reference ?? null, notes: out.notes ?? null, status: out.status ?? "active" },
  }
}
