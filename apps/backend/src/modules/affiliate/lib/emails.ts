// Email comparison for the self-referral check: trimmed, lower case, the
// "+tag" part dropped, and dots ignored for Gmail. Two spellings of one inbox
// compare equal.
export function normaliseEmail(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null
  }
  const trimmed = raw.trim().toLowerCase()
  const at = trimmed.lastIndexOf("@")
  if (at < 1 || at === trimmed.length - 1) {
    return null
  }
  let local = trimmed.slice(0, at)
  let domain = trimmed.slice(at + 1)
  const plus = local.indexOf("+")
  if (plus > 0) {
    local = local.slice(0, plus)
  }
  if (domain === "googlemail.com") {
    domain = "gmail.com"
  }
  if (domain === "gmail.com") {
    local = local.replace(/\./g, "")
  }
  return local ? `${local}@${domain}` : null
}

export function isValidEmail(raw: unknown): boolean {
  return typeof raw === "string" && raw.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw.trim())
}
