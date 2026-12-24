// The abandoned-cart reminder link never reopens the ORIGINAL cart. A cart id is a bearer value in Medusa (anyone
// holding it can read and change the cart), so handing a stranger's cart to a browser would let whoever planted the
// link read the cart's address, phone and age record or redirect its payment. Instead the link creates a NEW cart for
// the browser holding only what the reminder email already showed: the region, the sales channel and the line items.
// No email, address, phone, customer, metadata, promotion, shipping choice or age record is copied.

export type SourceCart = {
  id: string
  completed_at?: string | Date | null
  region_id?: string | null
  sales_channel_id?: string | null
  customer_id?: string | null
  customer?: { has_account?: boolean | null } | null
  items?: Array<{ variant_id?: string | null; quantity?: unknown } | null> | null
}

export type RestoreDeps = {
  loadCart: (cartId: string) => Promise<SourceCart | null>
  createCart: (input: { region_id: string; sales_channel_id?: string }) => Promise<string>
  /** Returns false when the line cannot be added (out of stock, unpublished, no price): it is skipped. */
  addItem: (cartId: string, line: { variant_id: string; quantity: number }) => Promise<boolean>
}

export type RestoreResult =
  | { ok: true; cart_id: string; source_cart_id: string; item_count: number; skipped: number }
  | { ok: false; reason: "invalid" | "completed" | "empty" | "sign_in" }

const MAX_LINES = 50
const MAX_QUANTITY = 99

/**
 * @param actorCustomerId the signed-in customer making the request, if any (from the auth token only).
 */
export async function restoreIntoNewCart(
  deps: RestoreDeps,
  sourceCartId: string,
  actorCustomerId: string | null
): Promise<RestoreResult> {
  const source = await deps.loadCart(sourceCartId)
  if (!source || !source.region_id) {
    return { ok: false, reason: "invalid" }
  }
  if (source.completed_at) {
    return { ok: false, reason: "completed" }
  }
  // A cart that belongs to a real account (not the guest record Medusa makes for a checkout email) is only
  // restored for that account holder, signed in.
  if (source.customer_id && source.customer?.has_account && actorCustomerId !== source.customer_id) {
    return { ok: false, reason: "sign_in" }
  }
  const lines = (source.items ?? [])
    .map((i) => ({ variant_id: i?.variant_id ?? "", quantity: Math.floor(Number(i?.quantity)) }))
    .filter((l) => l.variant_id && Number.isFinite(l.quantity) && l.quantity > 0)
    .slice(0, MAX_LINES)
    .map((l) => ({ ...l, quantity: Math.min(l.quantity, MAX_QUANTITY) }))
  if (!lines.length) {
    return { ok: false, reason: "empty" }
  }
  const newCartId = await deps.createCart({
    region_id: source.region_id,
    ...(source.sales_channel_id ? { sales_channel_id: source.sales_channel_id } : {}),
  })
  let added = 0
  for (const line of lines) {
    if (await deps.addItem(newCartId, line)) {
      added++
    }
  }
  if (!added) {
    return { ok: false, reason: "empty" }
  }
  return { ok: true, cart_id: newCartId, source_cart_id: source.id, item_count: added, skipped: lines.length - added }
}
