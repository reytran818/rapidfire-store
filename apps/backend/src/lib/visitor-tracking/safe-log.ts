// Failure lines for visitor tracking. Raw IP addresses, ip keys and device coordinates are bound into SQL, and the
// installed Knex interpolates bindings into a query error's message, so a route or job here NEVER logs or returns an
// error message. It writes a fixed category plus an allow-listed code: a Postgres SQLSTATE (five characters, letters
// and digits only) or a known Node network code. Anything else is "unknown".

export type TrackingFailureCategory = "ingest" | "location" | "link" | "ipinfo enrichment" | "retention" | "ipinfo health" | "ipinfo erasure"

const SQLSTATE = /^[0-9A-Z]{5}$/
const NODE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ABORT_ERR",
])

/** The allow-listed code of an error, never its message. */
export function failureCode(error: unknown): string {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined
  if (typeof code === "string" && (SQLSTATE.test(code) || NODE_CODES.has(code))) return code
  return "unknown"
}

export function trackingFailureLine(category: TrackingFailureCategory, error: unknown): string {
  return `[visitor-tracking] ${category} failed (code ${failureCode(error)})`
}
