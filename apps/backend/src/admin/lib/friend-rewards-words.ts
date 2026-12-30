// Plain words for the Friend referrals page. 100 points are one dollar of store credit.
export const pointsInWords = (points: number) =>
  `${points.toLocaleString("en-US")} points ($${(points / 100).toFixed(2)})`

export function rewardInWords(sender: number, friend: number) {
  return friend > 0
    ? `The inviter gets ${pointsInWords(sender)} and the friend gets ${pointsInWords(friend)}.`
    : `The inviter gets ${pointsInWords(sender)}. The friend gets no points.`
}

const day = (value: string) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })

export function stateInWords(state: string, release: string | null) {
  switch (state) {
    case "joined": return "Friend joined, no paid first order yet"
    case "ordered": return "First order placed, waiting for payment"
    case "pending": return release ? `Paid, points on hold until ${day(release)}` : "Paid, points on hold"
    case "earned": return "Points paid out"
    case "reversed": return "Points taken back (refund, return or cancellation)"
    case "refused": return "Refused, no points"
    default: return state
  }
}

// Staff only. The codes come from the referral rules (lib/friend-rewards/rules.ts) and from staff refusals; a shopper never sees them.
const REASONS: Record<string, string> = {
  monthly_limit: "The inviter has reached the limit of friends rewarded in 30 days.",
  lifetime_limit: "The inviter has reached the lifetime limit of rewarded friends.",
  same_account: "The friend and the inviter are the same account.",
  same_email: "The friend and the inviter use the same email address.",
  same_phone: "The friend and the inviter share a phone number.",
  same_address: "The friend and the inviter share a delivery address.",
  account_removed: "One of the two accounts was removed, so the match could not be checked.",
  below_minimum: "The order fell under the programme minimum after a refund or return.",
  canceled: "The order was cancelled.",
  ineligible: "The order does not qualify (not the friend's own first order, or not a paid account order).",
  affiliate: "An affiliate code owns this order, and an order earns one reward only.",
  inactive: "The programme was off, or was restarted after the friend joined.",
  duplicate_account: "Refused by staff: duplicate account.",
  shared_household: "Refused by staff: shared household.",
  eligibility_failed: "Refused by staff: eligibility failed.",
  suspected_abuse: "Refused by staff: suspected abuse.",
}
export const reasonInWords = (reason: string) => REASONS[reason] ?? reason.replaceAll("_", " ")

export type FriendOrderView = {
  claim: { state: string; reason?: string | null } | null
  minimum_cents?: number | null
  remaining_cents?: number | null
}

/**
 * The refund form's warning: a refund of `itemsCents` of item money may take the order under the programme minimum, and
 * then the friend's reward (and the inviter's) is taken back. Only for a claim that is still live. Words, never a block.
 */
export function friendRefundWarning(view: FriendOrderView | null | undefined, itemsCents: number): string | null {
  if (!view?.claim || !["ordered", "pending", "earned"].includes(view.claim.state)) return null
  if (view.minimum_cents == null || view.remaining_cents == null || itemsCents <= 0) return null
  // Already under the minimum: this refund changes nothing more. Still over it afterwards: nothing to say.
  if (view.remaining_cents < view.minimum_cents) return null
  if (view.remaining_cents - itemsCents >= view.minimum_cents) return null
  return `This refund may take the order under the friend referral minimum of $${(view.minimum_cents / 100).toFixed(2)}. If it does, the friend's reward and the inviter's are taken back.`
}

export const REFUSAL_REASONS = [
  ["duplicate_account", "Duplicate account"],
  ["shared_household", "Shared household"],
  ["eligibility_failed", "Eligibility failed"],
  ["suspected_abuse", "Suspected abuse"],
] as const
