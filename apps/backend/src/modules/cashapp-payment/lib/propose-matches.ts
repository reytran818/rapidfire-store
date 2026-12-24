import { parseAmountToCents } from "./amount"
import { isValidReference } from "./reference"

// Read-only helper for the person who matches a Cash App statement against the awaiting list (audit F8). It PROPOSES; it
// never captures, never marks anything paid and never changes a payment. Marking paid stays with "Mark paid" (amount to the
// cent, a reserved txn id, the per-payment lock).

export type AwaitingPayment = { payment_id: string; order_id: string | null; display_id: number | null; reference: string | null; amount_cents: number }

export type Proposal = {
  line: number
  text: string
  amount_cents: number | null
  reference: string | null
  /** Only exact identifies a payment. Every uncertain line is left for staff with no payment ids. */
  match: "exact" | "reference_amount_differs" | "unknown_reference" | "multiple_amounts" | "ambiguous"
  payment_ids: string[]
}

export const MAX_STATEMENT_LINES = 2000
// Collect reference-like tokens before validating the alphabet, so a typo cannot disappear.
const REFERENCE_LIKE = /\bRF(?:[-_\u2010-\u2015\u2212][^\s,;:()]*|\s+[a-z0-9]+|[a-z0-9]+)?/gi
// Keep the entire numeric token, including malformed separators, and count occurrences, not distinct values.
const AMOUNT_IN_TEXT = /\$\s*[\d.,]+|(?<![\w.])\d[\d,]*\.\d[\d.,]*/g
const WELL_FORMED_AMOUNT = /^\$?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/
const UNCERTAIN_DIRECTION = /\b(?:dr|negative|balance|total|debits?|withdraw\w*|sent|send|outgoing|paid|purchase\w*|refund\w*|fees?|(?:payment|transfer)\s+to)\b/i

/** Pure. A proposal requires one explicit incoming (+) amount and one known, unique open-order reference. */
export function proposeMatches(statement: string, awaiting: AwaitingPayment[]): Proposal[] {
  const proposals: Proposal[] = []
  statement.split(/\r?\n/).slice(0, MAX_STATEMENT_LINES).forEach((raw, index) => {
    const text = raw.trim()
    if (!text) return
    const refs = [...text.matchAll(REFERENCE_LIKE)]
    const reference = refs.length === 1 ? refs[0][0].toUpperCase() : null
    // Removing references also keeps numeric-looking codes out of amount parsing.
    const withoutRefs = text.replace(REFERENCE_LIKE, " ")
    const amounts = [...withoutRefs.matchAll(AMOUNT_IN_TEXT)]
    if (!refs.length && !amounts.length) return
    const token = amounts[0]
    const cents = token && WELL_FORMED_AMOUNT.test(token[0]) ? parseAmountToCents(token[0].replace(/[$\s]/g, "")) ?? null : null
    const base = { line: index + 1, text: text.slice(0, 200), amount_cents: amounts.length === 1 ? cents : null, reference }
    const refuse = (match: Proposal["match"] = "ambiguous") => proposals.push({ ...base, match, payment_ids: [] })
    if (amounts.length > 1) {
      refuse("multiple_amounts")
      return
    }
    if (!reference || !isValidReference(reference)) {
      refuse()
      return
    }
    const hits = awaiting.filter((payment) => payment.reference === reference)
    if (!hits.length) {
      refuse("unknown_reference")
      return
    }
    // A single plus immediately before the amount is our only accepted incoming notation.
    // All other signs, parentheses and conflicting direction words make the whole line uncertain.
    const before = token ? withoutRefs.slice(0, token.index) : ""
    const rest = token ? before.replace(/\+\s*$/, "") + withoutRefs.slice((token.index ?? 0) + token[0].length) : withoutRefs
    // Only an ordinary month/day heading can account for otherwise unclassified numbers.
    const remainder = rest.replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\b/gi, " ")
    const after = token ? withoutRefs.slice((token.index ?? 0) + token[0].length) : ""
    if (
      hits.length !== 1 || !hits[0].order_id || amounts.length !== 1 || cents === null || cents <= 0 ||
      !/\+\s*$/.test(before) || /[\p{Ps}\p{Pe}\p{Pd}\p{Sm}\p{Sc}]/u.test(rest) || /^\w/.test(after) ||
      /\b\d/.test(remainder) || UNCERTAIN_DIRECTION.test(withoutRefs)
    ) {
      refuse()
      return
    }
    if (cents !== hits[0].amount_cents) {
      refuse("reference_amount_differs")
      return
    }
    proposals.push({ ...base, match: "exact", payment_ids: [hits[0].payment_id] })
  })
  return proposals
}
