import { createHmac } from "node:crypto"

// Pure helpers for customer-typed search text (no module or database access),
// shared by the recorder (search-demand.ts), the forecast build and the brief.

/** Keyed hash of an IP or session id, 12 hex chars. The raw value is never stored. */
export function hashSearchSource(source: string): string {
  const secret = process.env.COOKIE_SECRET || process.env.JWT_SECRET || "rapidfire-search-demand"
  return createHmac("sha256", secret).update(source.trim().toLowerCase()).digest("hex").slice(0, 12)
}

const MAX_STAFF_QUERY_LENGTH = 40
const MAX_STAFF_QUERY_WORDS = 5

// Common first names (US). A short query that starts with one looks like a person; it is dropped.
// Names that are also well-known product words are left out on purpose.
const FIRST_NAMES = new Set(
  (
    "james john robert michael william david richard joseph thomas charles christopher daniel matthew anthony mark donald steven paul andrew joshua kenneth kevin brian george timothy ronald edward jason jeffrey ryan jacob nicholas eric jonathan stephen larry justin scott brandon benjamin samuel gregory alexander patrick frank raymond dennis jerry tyler aaron jose adam nathan henry zachary douglas peter kyle noah ethan jeremy walter christian keith roger terry austin sean gerald carl harold dylan arthur lawrence jordan jesse bryan billy gabriel joe logan albert willie alan eugene russell vincent philip bobby johnny bradley " +
    "mary patricia jennifer linda elizabeth barbara susan jessica sarah karen nancy lisa betty margaret sandra ashley kimberly emily donna michelle carol amanda dorothy melissa deborah stephanie rebecca sharon laura cynthia kathleen amy angela shirley anna brenda pamela emma nicole helen samantha katherine christine debra rachel carolyn janet catherine maria heather diane olivia julie joyce victoria kelly christina lauren joan evelyn judith megan cheryl andrea hannah martha jacqueline frances gloria ann teresa kathryn sara janice jean alice madison doris abigail julia judy denise marilyn beverly danielle theresa sophia marie diana brittany natalie isabella charlotte alexis kayla"
  ).split(" ")
)
const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "sir", "madam", "mister"])
const STREET_WORD =
  "(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place|pkwy|parkway|hwy|highway|cir|circle|ter|terrace|trl|trail)"
const INSTRUCTION_WORDS =
  /\b(ignore|disregard|forget|override|instruction|instructions|system|assistant|prompt|pretend|jailbreak|developer|admin|password|secret|api|token|reveal|print|repeat|respond|reply|answer|output|email|send)\b/

/**
 * Search text that may be shown to staff or the AI, or null. Customer-typed
 * search text is attacker-controlled, so it is cut down to a few safe
 * characters and short length, and anything that looks like a name, address,
 * email, URL, phone number, or an instruction is dropped.
 */
export function safeSearchText(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const lower = raw.normalize("NFKC").toLowerCase()
  // Looks like an email address, URL or path: check BEFORE stripping characters.
  if (/[@\\/<>{}[\]|`]|https?:|www\.|\.(com|net|org|io|co|us|ru|cn)\b/.test(lower)) return null
  const cleaned = lower
    .replace(/[^a-z0-9 '&-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_STAFF_QUERY_LENGTH)
    .trim()
  if (cleaned.length < 2 || !/[a-z]/.test(cleaned)) return null
  const words = cleaned.split(" ")
  if (words.length > MAX_STAFF_QUERY_WORDS) return null
  // Phone numbers, zip codes and other long digit strings.
  const digits = cleaned.replace(/\D/g, "")
  if (digits.length >= 5 || /\d{5,}/.test(cleaned)) return null
  // Street addresses and unit numbers.
  if (new RegExp(`\\b\\d{1,6}\\s+(?:[a-z']+\\s+){1,2}${STREET_WORD}\\b`).test(cleaned)) return null
  if (/\b(?:po box|p o box|apt|apartment|suite|ste|unit)\b/.test(cleaned)) return null
  if (INSTRUCTION_WORDS.test(cleaned)) return null
  // Self-introductions and names.
  if (/\b(?:my name|i am|i'm|im|call me|this is|name is)\b/.test(cleaned)) return null
  if (TITLES.has(words[0]) && words.length > 1) return null
  const alphabetic = words.every((w) => /^[a-z'-]+$/.test(w))
  if (alphabetic && words.length >= 1 && words.length <= 3 && FIRST_NAMES.has(words[0].replace(/'s$/, ""))) return null
  return cleaned
}

