/**
 * What the shopper is told when the answer to Place order is lost. Either hop can lose it: the backend's answer to
 * the completion, or the confirmation page after the server already placed the order (and cleared the cart cookie).
 * The order may exist, so this says neither "failed" nor "placed". Trying again completes the SAME cart id the button
 * kept, and Medusa links a completed cart to its one order, so a retry returns that order or, if none was placed, tries
 * once more. Nothing looks the outcome up on its own (owner decision 67).
 */
export const ORDER_UNCONFIRMED =
  "We couldn't confirm your order. It may have gone through. Check your email and your orders before you try again."

/**
 * True only when the backend clearly refused the completion (a 4xx answer that means "nothing was done"). A lost
 * answer, a 5xx (a proxy timeout can hide a completion that went on), a request timeout or "already being completed"
 * leaves the outcome unknown.
 */
export function isCompletionRefusal(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 409
}
