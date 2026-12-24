import { RULES, maskNames, type RuleId, type Severity, type Violation } from "../ai/listing/compliance"

// Automatic screening of review and testimonial text with the store's existing California copy rules
// (src/lib/ai/listing/compliance.ts, from docs/product-marketing-context.md). A customer review is still a
// statement the store publishes, so the same lists apply: no health, effect, potency or youth-appeal claims.
//
// It is a screen, never a clearance. Staff read every review before it is public. What it does:
//   - the listing rules run unchanged, except price/deal talk and delivery talk are only flagged for reviews (a
//     customer saying a product was good value or arrived quickly is not an advertisement claim, but staff should
//     see it); formatting and ungrounded-number checks do not apply to customer prose
//   - contact details (email, phone number, link, handle) are blocked: reviews are public and must carry no PII
//   - ALL CAPS shouting and repeated characters are flagged
// "block" = cannot be approved until staff edit the text so it passes; "flag" = staff may approve after reading.

export type ReviewRuleId = RuleId | "contact_info" | "spelled_contact" | "shouting" | "minor_reference" | "pregnancy" | "driving"
export type ReviewViolation = Omit<Violation, "rule"> & { rule: ReviewRuleId }

export type ReviewScreening = {
  /** Anything at all was found: the queue shows the review highlighted. */
  flagged: boolean
  /** A block is present: it cannot be approved as written. */
  blocked: boolean
  violations: ReviewViolation[]
}

const DOWNGRADE_FOR_REVIEWS: RuleId[] = ["price_or_deal", "delivery_or_stock"]

// Words in the effect list that customers use in ordinary sentences ("great experience", "high quality"). Only
// flagged, so staff look; "body high", "get high", "effects" in the sense of a drug effect still block through
// their own multi-word entries or when staff do not edit them away.
const ORDINARY_EFFECT_WORDS = new Set(["experience", "high"])

const CONTACT_PATTERNS: Array<{ pattern: RegExp; message: string }> = [
  { pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, message: "Contains an email address." },
  { pattern: /(?:\+?\d[\s().-]?){9,}/g, message: "Contains something that looks like a phone number." },
  { pattern: /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|net|org|io|co|shop|store|ly|me|app)\b/gi, message: "Contains a web link." },
  { pattern: /(?:^|\s)@[A-Za-z0-9_.]{3,}/g, message: "Contains a social handle." },
]

// Review-specific rules on top of the listing list: the people and situations a customer writes about. A reference to a
// minor, pregnancy or driving after use is never something the store can publish (BPC 26150-26156, 4 CCR 15040).
const rw = (list: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.join("|")})(?![\\p{L}\\p{N}])`, "giu")

const EXTRA_RULES: Array<{ id: ReviewRuleId; severity: Severity; message: string; pattern: RegExp }> = [
  {
    id: "minor_reference",
    severity: "block",
    message: "Mentions a minor, a young person or an age under 21.",
    pattern: rw([
      "teen(?:s|ager|agers|aged)?", "kids?", "child(?:ren)?", "sons?", "daughters?", "nephews?", "nieces?", "minors?",
      "under[- ]?age(?:d)?", "high[- ]?school(?:er|ers)?", "students?", "grand(?:son|daughter|kids?|children)", "little (?:brother|sister)",
      "(?:1[0-9]|20)\\s?(?:yo|y/o|y\\.o\\.|yrs?\\.?(?:[- ]old)?|years?[- ]old)",
      "(?:1[0-9]|20)(?:th)? birthday", "turn(?:ed|ing|s) (?:1[0-9]|20)", "(?:i'?m|im|i am|aged?) (?:1[0-9]|20)", "under 21",
    ]),
  },
  {
    id: "pregnancy",
    severity: "block",
    message: "Mentions pregnancy or breastfeeding.",
    pattern: rw(["pregnan(?:t|cy|cies)", "breast[- ]?feed(?:ing)?", "lactat(?:e|ing|ion)", "trimester", "expecting mother", "nursing mother"]),
  },
  {
    id: "driving",
    severity: "block",
    message: "Mentions driving or operating machinery after use.",
    pattern: rw(["driv(?:e|es|ing)", "drove", "behind the wheel", "operat(?:e|ing) machinery", "(?:before|after) (?:a )?(?:drive|driving|work)"]),
  },
  {
    id: "spelled_contact",
    severity: "flag",
    message: "May spell out a contact address or handle (for example \"at gmail dot com\", \"insta\", \"t dot me\").",
    pattern: rw([
      "t\\s*dot\\s*me", "dot\\s*(?:com|net|org|io|co|me)", "[a-z0-9]+\\s+at\\s+[a-z0-9]+\\s+dot\\s+[a-z]+", "at\\s+(?:gmail|yahoo|hotmail|icloud|proton)",
      "(?:gmail|yahoo|hotmail|icloud|protonmail)", "(?:insta|ig|snap|tg|telegram|whatsapp|wickr|signal|kik|discord)\\s*(?:me|handle|is|:|-|@)\\s*\\S+",
      "(?:dm|text|call|hit) me",
    ]),
  },
]

export type ScreenOptions = {
  /**
   * Testimonials are advertising (BPC 26150-26156, 4 CCR 15040): price, deal, free, giveaway, bogo and delivery talk is
   * a BLOCK there, where a review only flags it.
   */
  strict?: boolean
}

export function screenReviewText(text: string, names: Array<string | null | undefined> = [], options: ScreenOptions = {}): ReviewScreening {
  const violations: ReviewViolation[] = []
  const masked = maskNames(text, names)

  for (const rule of RULES) {
    rule.pattern.lastIndex = 0
    for (const match of masked.matchAll(rule.pattern)) {
      const ordinary = rule.id === "effect_claim" && ORDINARY_EFFECT_WORDS.has(match[0].toLowerCase())
      const severity: Severity = !options.strict && (DOWNGRADE_FOR_REVIEWS.includes(rule.id) || ordinary) ? "flag" : rule.severity
      violations.push({ rule: rule.id, severity, match: match[0], message: rule.message })
    }
  }
  // CBD is potency talk (same as listing copy).
  for (const match of masked.matchAll(/(?<![\p{L}\p{N}])cbda?(?![\p{L}\p{N}])/giu)) {
    violations.push({
      rule: "potency_claim",
      severity: "block",
      match: match[0],
      message: RULES.find((r) => r.id === "potency_claim")!.message,
    })
  }
  for (const rule of EXTRA_RULES) {
    rule.pattern.lastIndex = 0
    for (const match of masked.matchAll(rule.pattern)) {
      violations.push({ rule: rule.id, severity: rule.severity, match: match[0].trim(), message: rule.message })
    }
  }
  for (const { pattern, message } of CONTACT_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      violations.push({ rule: "contact_info", severity: "block", match: match[0].trim(), message })
    }
  }
  const letters = text.replace(/[^A-Za-z]/g, "")
  if (letters.length >= 12 && letters === letters.toUpperCase()) {
    violations.push({ rule: "shouting", severity: "flag", match: text.slice(0, 24), message: "Written in capitals." })
  }

  const seen = new Set<string>()
  const unique = violations.filter((v) => {
    const key = `${v.rule}:${v.match.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return {
    flagged: unique.length > 0,
    blocked: unique.some((v) => v.severity === "block"),
    violations: unique,
  }
}

/** Screens a title and body together (a review has both). */
export function screenReview(
  input: { title?: string | null; body: string },
  names: Array<string | null | undefined> = []
): ReviewScreening {
  return screenReviewText([input.title, input.body].filter(Boolean).join(". "), names)
}

/** Testimonial text and name: the strict screen (price, deal and delivery claims block). */
export function screenTestimonial(input: { quote: string; author_name?: string }, names: Array<string | null | undefined> = []): ReviewScreening {
  return screenReviewText([input.quote, input.author_name].filter(Boolean).join(". "), names, { strict: true })
}
