import { checkTitle, maskNames } from "../ai/listing/compliance"
import { screenReviewText, type ReviewViolation } from "../reviews/compliance"

// A dry run of the store's California copy rules over a draft post. Nothing is stored or sent. It is a screen, never a
// clearance: a person reads every post. Posts are advertising, so this is the STRICT screen (price, deal, free, giveaway
// and delivery talk block), plus one rule of its own: a claim that something is new must be backed by the store's own
// dates (see new-since.ts), because `created_at` alone is the import date for imported stock.

export type PostRuleId = ReviewViolation["rule"] | "newness_claim" | "availability_claim"
export type PostViolation = Omit<ReviewViolation, "rule"> & { rule: PostRuleId }
export type PostScreening = { flagged: boolean; blocked: boolean; violations: PostViolation[] }

// Newness words. Used to FLAG a post with no product (a person checks new_since) and to NAME the offending word in a
// block. They do not decide a block for a chosen product: that is deny by default (PLAIN_FACT_WORDS below), so a
// phrasing nobody listed cannot pass.
const NEWNESS_WORDS = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:new(?:er|est|ly)?|just|fresh(?:er|est|ly)?|arriv(?:e[sd]?|ing|als?)|drop(?:s|ped|ping)?|launch(?:es|ed|ing)?|introduc\\p{L}*|latest|recent(?:ly)?|debut(?:s|ed|ing)?|unveil\\p{L}*|premier(?:e|es|ed|ing)?|hot off|first look|sneak peek|brand[ -]new|newcomers?|meet(?:s|ing)?|say(?:s|ing)? hello|welcom\\p{L}*|join(?:s|ed|ing)?|land(?:s|ed|ing)?|now stocking|now live|out now|additions?)(?![\\p{L}\\p{N}])",
  "giu"
)

// For a product that is not provably new the post may only be a plain fact sentence: every word must be one of these
// (connectors, product kinds, sizes, strain types, stock words), a number with a short unit ("3g", "5"), or the masked
// product, brand or category name. Anything else is blocked, whatever it means. A false block costs staff one edit; a
// false pass is an unprovable "new" claim. The list only ever needs to hold words that carry no claim.
const PLAIN_FACT_WORDS = new Set(
  ("name a an the of and or with from by in is are for to at as this that it its our " +
    "stock available now today " +
    "strain strains brand product products type types category tier flower flowers pre roll rolls preroll prerolls joint joints blunt blunts " +
    "vape vapes cartridge cartridges cart carts edible edibles gummy gummies chocolate chocolates concentrate concentrates " +
    "pack packs pk gram grams g oz ounce ounces eighth quarter half size sizes unit units " +
    "indica sativa hybrid cbd").split(" ")
)
const isPlainFactWord = (word: string) => PLAIN_FACT_WORDS.has(word) || /^\d+(?:[a-z]{1,3})?$/u.test(word)

// Preserve contact punctuation: emails and handles can contain hyphens and underscores.
// Other claims use the stronger normalization, with names normalized the same way before masking.
const canonical = (text: string) => text.normalize("NFKC").replace(/[‘’ʼ]/gu, "'")
const normalize = (text: string) => canonical(text).replace(/[\p{Dash}_]/gu, " ").replace(/\s+/gu, " ").trim()

const DAY_MS = 24 * 60 * 60 * 1000
const REVIEW_TITLE_RULES = new Set<ReviewViolation["rule"]>([
  "minor_reference", "pregnancy", "driving", "spelled_contact", "shouting",
])

export function screenPostCopy(
  text: string,
  options: {
    /** Names the catalog already uses (brand, category): masked everywhere. */
    names?: Array<string | null | undefined>
    /** The product's title: screened first, then masked once only when it has no block. */
    title?: string | null
    /** The product's recorded newness. Omit when no product was given. */
    product?: { new_since: string | null; in_stock?: boolean | null }
    /** How recent "new" must be. */
    recentDays?: number
    now?: number
  } = {}
): PostScreening {
  const now = options.now ?? Date.now()
  const window = (options.recentDays ?? 30) * DAY_MS
  const names = (options.names ?? []).map((name) => name ? normalize(name) : name)
  const contactNames = (options.names ?? []).map((name) => name ? canonical(name) : name)
  const title = options.title ? normalize(options.title) : options.title
  const titleViolations: ReviewViolation[] = title ? checkTitle(title, { names }) : []
  // Strong normalization must not erase title formatting violations before checkTitle sees them.
  if (options.title) {
    // Check review-only rules without masking names. Listing rules still use checkTitle's candy-name exceptions.
    const reviewTitle = screenReviewText(normalize(options.title), [], { strict: true }).violations
      .filter((v) => REVIEW_TITLE_RULES.has(v.rule))
    const titleContacts = screenReviewText(canonical(options.title), [], { strict: true }).violations
      .filter((v) => v.rule === "contact_info")
      .map((v) => v.message === "Contains a web link." ? { ...v, severity: "flag" as const } : v)
    for (const violation of [
      ...checkTitle(canonical(options.title), { names: contactNames }),
      ...reviewTitle,
      ...titleContacts,
    ]) {
      if (!titleViolations.some((v) => v.rule === violation.rule && v.match === violation.match)) titleViolations.push(violation)
    }
  }
  const mayMaskTitle = !titleViolations.some((v) => v.severity === "block")
  const masked = maskNames(normalize(text), names, mayMaskTitle ? title : null)
  const contactTitle = mayMaskTitle && options.title ? canonical(options.title) : null
  const contactText = maskNames(canonical(text), contactNames, contactTitle)
  const inStockProven = options.product?.in_stock === true
  // Stock wording is true for a product the store proves is in stock, so the general stock screen must not block it.
  // Delivery, ordering and every other rule still apply.
  const base = screenReviewText(masked, [], { strict: true })
  const contacts = screenReviewText(contactText, [], { strict: true }).violations.filter((v) => v.rule === "contact_info")
  const violations: PostViolation[] = [
    ...titleViolations,
    ...base.violations.filter((v) => v.rule !== "contact_info" && !(inStockProven && v.rule === "delivery_or_stock" && /^(?:in[ -]?stock|available(?: now)?|availability)$/iu.test(v.match.trim()))),
    ...contacts,
  ].map((v) => (v.rule === "contact_info" && v.message === "Contains a web link." ? { ...v, severity: "flag" as const } : v))

  const newWord = masked.match(NEWNESS_WORDS)?.[0]

  if (!options.product) {
    // No product given: the store cannot judge, so a person is asked to check (flag only, never a block).
    if (newWord) {
      violations.push({
        rule: "newness_claim",
        severity: "flag",
        match: newWord,
        message: "Says something is new. Check new_since on /admin/content/products for this product before posting.",
      })
    }
  } else {
    // Deny by default, no vocabulary and no negation handling: a post about a product that is not provably in stock is
    // blocked whatever it says. (A post for a chosen product is about that product, named or not.)
    if (!inStockProven) {
      const soldOut = options.product.in_stock === false
      violations.push({
        rule: "availability_claim",
        severity: "block",
        match: masked.slice(0, 40),
        message: soldOut
          ? "This product is sold out; posts about it are blocked until it is back in stock."
          : "Stock for this product cannot be confirmed; posts are blocked until it shows in stock.",
      })
    }
    const since = options.product.new_since
    const sinceMs = typeof since === "string" ? Date.parse(since) : Number.NaN
    let newReason: string | null = null
    if (!Number.isFinite(sinceMs)) {
      newReason = "The store cannot show this product is new (no recorded publish and first-stock dates, or it predates the stock ledger)."
    } else if (now - sinceMs > window) {
      newReason = `This product became new on ${new Date(sinceMs).toISOString().slice(0, 10)}, which is more than ${options.recentDays ?? 30} days ago.`
    }
    if (newReason) {
      // Deny by default: no word list decides this. Every word that is not a plain fact blocks, so "Presenting",
      // "Hello" or a phrasing nobody has thought of cannot imply newness for a product the store cannot show is new.
      const stray = (masked.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !isPlainFactWord(w))
      if (stray.length > 0) {
        violations.push({
          rule: "newness_claim",
          severity: "block",
          match: newWord ?? stray.slice(0, 3).join(" "),
          message: `${newReason} Until then a post may only state plain facts (name, brand, type, size, stock). Edit out: ${[...new Set(stray)].slice(0, 5).join(", ")}.`,
        })
      }
    }
  }

  return { flagged: violations.length > 0, blocked: violations.some((v) => v.severity === "block"), violations }
}
