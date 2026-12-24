// Referral codes: 3-32 characters, letters, digits, "_" and "-", starting with a
// letter or digit. URL-safe without encoding. Unique case-insensitively.
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/

/** The code as staff or a visitor typed it, trimmed; null when it is not a valid code. */
export function cleanCode(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null
  }
  const trimmed = raw.trim()
  return CODE_RE.test(trimmed) ? trimmed : null
}

/** The unique, case-insensitive form. */
export function codeKey(raw: unknown): string | null {
  const cleaned = cleanCode(raw)
  return cleaned ? cleaned.toLowerCase() : null
}

/** Random suggestion for a new code, no look-alike characters. */
export function randomCode(random: () => number = Math.random, length = 8): string {
  const alphabet = "ABCDEFGHJKMNPQRSTVWXYZ23456789"
  let out = ""
  for (let i = 0; i < length; i++) {
    out += alphabet[Math.floor(random() * alphabet.length)]
  }
  return out
}
