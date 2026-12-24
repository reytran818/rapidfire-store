// Browser error reports (POST /store/client-errors, fed by the storefront's tiny beacon). The goal is to know a
// release broke something, not to know who saw it, so everything is reduced before it is logged:
//   - addresses lose their query string and fragment, and an id-like path segment becomes ":id"
//   - emails, long digit runs, JWT-like tokens and long opaque strings in messages/stacks are replaced
//   - everything is length-capped; unknown fields are dropped
// Pure and unit tested.

export const MAX_MESSAGE = 300
export const MAX_STACK = 1500

export type ClientErrorReport = {
  kind: "error" | "unhandledrejection" | "render"
  message: string
  stack: string | null
  page: string
  source: string | null
  line: number | null
  column: number | null
  release: string | null
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const JWT = /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]{2,}/g
const LONG_DIGITS = /\d{6,}/g
const OPAQUE = /\b[A-Za-z0-9_-]{32,}\b/g
const BEARER = /\b(?:bearer|token|key|secret|password|authorization)[=:\s]+\S+/gi

export function scrubText(value: unknown, max: number): string {
  if (typeof value !== "string") return ""
  return value
    .replace(BEARER, (m) => `${m.split(/[=:\s]/)[0]} [redacted]`)
    .replace(JWT, "[token]")
    .replace(EMAIL, "[email]")
    .replace(OPAQUE, "[id]")
    .replace(LONG_DIGITS, "[n]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .slice(0, max)
}

/** Path only: no query, no fragment, no host; id-like segments collapsed. */
export function scrubPage(value: unknown): string {
  if (typeof value !== "string") return "/"
  let path = value
  try {
    path = new URL(value, "https://x.invalid").pathname
  } catch {
    path = value.split(/[?#]/)[0]
  }
  return (
    path
      .split("/")
      .map((seg) => (/^(?:ord|order|cart|cus|payc|pay|verif)_[\w]+$/i.test(seg) || /^[A-Za-z0-9_-]{24,}$/.test(seg) || /^\d{5,}$/.test(seg) ? ":id" : seg))
      .join("/")
      .slice(0, 160) || "/"
  )
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e7 ? Math.floor(v) : null)

/** Returns null when the payload is not a usable report. */
export function normaliseReport(raw: unknown): ClientErrorReport | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  const message = scrubText(r.message, MAX_MESSAGE).trim()
  if (!message) return null
  const kind = r.kind === "unhandledrejection" || r.kind === "render" ? r.kind : "error"
  const source = typeof r.source === "string" && r.source ? scrubPage(r.source) : null
  const release = typeof r.release === "string" && /^[\w.-]{1,40}$/.test(r.release) ? r.release : null
  return {
    kind,
    message,
    stack: typeof r.stack === "string" && r.stack ? scrubText(r.stack, MAX_STACK) : null,
    page: scrubPage(r.page),
    source,
    line: num(r.line),
    column: num(r.column),
    release,
  }
}

/** Same bug from many browsers = one key, so a burst is logged once per window. */
export function reportFingerprint(r: ClientErrorReport): string {
  return `${r.kind}|${r.message.slice(0, 120)}|${r.source ?? ""}|${r.line ?? ""}`
}
