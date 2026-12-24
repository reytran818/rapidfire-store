// Allocation belongs to the refund, never to buyer-writable order metadata.
export type RefundReturnLink = { return_item_id: string; amount_cents: number }
export type RefundAllocation = {
  items_cents: number
  shipping_cents: number
  tax_cents: number
  /** Explicit overlap with these return lines; an empty list declares independent item money. */
  return_links?: RefundReturnLink[]
}
export const REFUND_ALLOCATION_PREFIX = "rewards-refund-v1:"

export function refundAllocation(value: unknown, amountCents: number, allowLegacy = false): RefundAllocation {
  const allocation = value as RefundAllocation | null
  const parts = [allocation?.items_cents, allocation?.shipping_cents, allocation?.tax_cents]
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 || !allocation || parts.some((part) => !Number.isSafeInteger(part) || Number(part) < 0)
    || parts.reduce((sum, part) => sum + BigInt(Number(part)), 0n) !== BigInt(amountCents)) {
    throw new Error("Refund allocation must contain nonnegative integer cents summing to the refund amount")
  }
  const links = allocation.return_links
  if (links === undefined && allocation.items_cents > 0 && !allowLegacy) {
    throw new Error("Refund return attribution is missing; complete the refund allocation")
  }
  if (links !== undefined && (!Array.isArray(links) || links.some((link) => !link
    || typeof link.return_item_id !== "string" || !link.return_item_id.trim()
    || !Number.isSafeInteger(link.amount_cents) || link.amount_cents <= 0)
    || new Set(links.map((link) => link.return_item_id)).size !== links.length
    || links.reduce((sum, link) => sum + BigInt(link.amount_cents), 0n) > BigInt(allocation.items_cents))) {
    throw new Error("Refund return attribution must contain unique return lines and positive cents within item money")
  }
  return {
    items_cents: allocation.items_cents, shipping_cents: allocation.shipping_cents, tax_cents: allocation.tax_cents,
    ...(links !== undefined ? { return_links: links.map((link) => ({ return_item_id: link.return_item_id, amount_cents: link.amount_cents })).sort((a, b) => a.return_item_id.localeCompare(b.return_item_id)) } : {}),
  }
}

/** The core refund body accepts a note; this versioned envelope survives its strict validator and the refund transaction. */
export function allocationFromRefund(refund: { metadata?: Record<string, unknown> | null; note?: string | null }, cents: number, allowLegacy = false): RefundAllocation {
  if (refund.metadata?.rewards_allocation) return refundAllocation(refund.metadata.rewards_allocation, cents, allowLegacy)
  if (refund.note?.startsWith(REFUND_ALLOCATION_PREFIX)) {
    let value: { allocation?: unknown }
    try { value = JSON.parse(refund.note.slice(REFUND_ALLOCATION_PREFIX.length)) } catch {
      throw new Error("Refund allocation note is invalid")
    }
    return refundAllocation(value?.allocation, cents, allowLegacy)
  }
  throw new Error("Refund allocation is missing; use the order's allocated refund control")
}

export function allocationNote(allocation: RefundAllocation, note = ""): string {
  return REFUND_ALLOCATION_PREFIX + JSON.stringify({ allocation, note })
}
