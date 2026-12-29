// Reduces a browser CSP violation report to one safe log line: the directive, the blocked origin (never its path or
// query) and the page path. Pure, unit tested. Accepts both report shapes (report-uri and Reporting API).

type Raw = Record<string, unknown>

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max).replace(CONTROL, "") : "")

/** A directive name is lower-case letters and hyphens ("script-src-elem"); anything else is not a real report. */
const DIRECTIVE = /^[a-z-]{1,60}$/

const originOnly = (value: string): string => {
  if (!value) return ""
  if (["inline", "eval", "data", "blob", "self", "wasm-eval"].includes(value)) return value
  try {
    const u = new URL(value)
    return u.protocol === "data:" || u.protocol === "blob:" ? u.protocol.slice(0, -1) : u.origin
  } catch {
    return "invalid"
  }
}

// The code in an order transfer link accepts the transfer, and the id of an order opens it: neither belongs in a log.
const SECRET = /(\/transfer\/)[^/]+|\b[a-z]{2,12}_[0-9A-Za-z]{8,}/g

const pathOnly = (value: string): string => {
  try {
    return new URL(value).pathname.replace(SECRET, (_, transfer) => (transfer ? `${transfer}:code` : ":id")).slice(0, 120)
  } catch {
    return ""
  }
}

export type CspViolation = { directive: string; blocked: string; page: string; disposition: string }

export function summariseCspReport(body: unknown): CspViolation[] {
  const items: Raw[] = Array.isArray(body)
    ? (body as Raw[])
    : body && typeof body === "object"
      ? [body as Raw]
      : []
  const out: CspViolation[] = []
  for (const item of items.slice(0, 5)) {
    // report-uri: { "csp-report": {...} }; Reporting API: { type: "csp-violation", body: {...} }
    const r = ((item["csp-report"] as Raw | undefined) ?? (item.body as Raw | undefined) ?? item) as Raw
    const directive = str(r["effective-directive"] ?? r.effectiveDirective ?? r["violated-directive"] ?? r.violatedDirective, 100)
    if (!DIRECTIVE.test(directive)) continue
    out.push({
      directive,
      blocked: originOnly(str(r["blocked-uri"] ?? r.blockedURL ?? r.blockedUri)),
      page: pathOnly(str(r["document-uri"] ?? r.documentURL ?? r.documentUri)),
      disposition: /^(?:report|enforce)$/.test(str(r.disposition, 12)) ? str(r.disposition, 12) : "unknown",
    })
  }
  return out
}
