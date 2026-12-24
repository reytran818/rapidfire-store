export type ExistingReservation = {
  payment_session_id: string
  /** The exact amount the holding session was quoted. */
  expected_amount: string
  /** Amount seen on-chain when verified; null if the hash was never found mined. */
  received_amount: string | null
}

export type ReservationDecision =
  | "create"
  | "reuse"
  | "takeover"
  | "displace"
  | "contested"
  | "duplicate"

/**
 * The duplicate-hash rule. A transaction hash can pay for exactly one payment
 * session:
 * - never seen before: create the reservation (also for a hash that is not
 *   mined yet, so no other session can claim it while it waits);
 * - already reserved by this same session: idempotent re-check;
 * - reserved, but never seen mined, by a session whose quoted amount differs
 *   from what the now-mined transaction paid, while it verifies exactly for
 *   this session: "displace". The holder could never be paid by it, and
 *   without this anyone could block a customer by submitting their hash from
 *   the mempool first;
 * - reserved by a session that no longer exists (e.g. the cart's session was
 *   replaced) AND that session's exact amount equals this session's quote:
 *   "takeover", so the customer's money is not stranded. The amount only
 *   matches when this session inherited the same quote for the same cart;
 * - neither the holder's reservation nor this claim has been seen mined:
 *   "contested". Nobody can tell yet who the payer is (a mempool copier may
 *   have submitted the hash first), so this session keeps the hash as an
 *   unreserved pending hash and is re-checked; once the transaction is mined,
 *   "displace" (or "duplicate") decides by the exact amount;
 * - anything else: refuse.
 */
export function decideReservation(args: {
  existing: ExistingReservation | null
  sessionId: string
  /** This session's exact quoted amount. */
  sessionAmount: string
  ownerSessionExists: boolean
  /** Amount the transaction paid, when it is mined and verified for this session. */
  verifiedAmount: string | null
}): ReservationDecision {
  const { existing, sessionId, sessionAmount, ownerSessionExists, verifiedAmount } = args
  if (!existing) {
    return "create"
  }
  if (existing.payment_session_id === sessionId) {
    return "reuse"
  }
  if (
    existing.received_amount === null &&
    verifiedAmount !== null &&
    verifiedAmount === sessionAmount &&
    existing.expected_amount !== verifiedAmount
  ) {
    return "displace"
  }
  if (!ownerSessionExists && existing.expected_amount === sessionAmount) {
    return "takeover"
  }
  if (existing.received_amount === null && verifiedAmount === null) {
    return "contested"
  }
  return "duplicate"
}
