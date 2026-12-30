import { ApiError } from "./inventory-api"

// Plain fetch against the admin's own origin (session cookie auth), like the other admin libs.

export async function shippingRequest<T>(path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/admin/shipping-accounts${path}`, {
      credentials: "include",
      method: body === undefined ? "GET" : "POST",
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch {
    throw new Error("Could not reach the server. Check your connection and try again.")
  }
  const data = (await response.json().catch(() => ({}))) as T & { message?: string }
  if (!response.ok) throw new ApiError(data.message ?? `Something went wrong (${response.status}).`, response.status)
  return data
}

/**
 * Customer search. Sent as a POST body so a typed email or phone never appears in a URL (HTTP access logs record URLs).
 */
export const searchShippingPeople = <T = { people: PersonView[] }>(q: string) => shippingRequest<T>("/search", { q })

export type MatchingHealth = { ready: boolean; message: string | null; key_id: string | null; stale_rows: number; stale_reassignments: number }

export type AccountLabel = { id: string; title: string; carrier: string; status: string }

export type AccountSummary = {
  id: string
  title: string
  carrier: string
  nickname: string | null
  reference: string | null
  status: "active" | "paused" | "retired"
  notes: string | null
  order_count: number
  customer_count: number
  mixed_count: number
}

export type PersonView = {
  person_id: string
  customer_ids: string[]
  guest: boolean
  mixed: boolean
  current_accounts: AccountLabel[]
  accounts: Array<{ account_id: string; orders: number; first_at: string; last_at: string; account: AccountLabel }>
  orders: Array<{ order_id: string; display_id: number | null; account_id: string; at: string }>
  order_count: number
  last_at: string
  match_kinds: string[]
  current_on_this?: boolean
}

export type AssignmentView = {
  id: string
  order_id: string
  order_display_id: number | null
  account_id: string
  customer_id: string | null
  order_customer_id: string | null
  match_basis: string
  match_reasons: string[]
  is_override: boolean
  reason: string | null
  source: string
  assigned_by: string | null
  created_at: string
  superseded_at: string | null
  account?: AccountLabel | null
}

export const SECRET_NOTE = "Never enter carrier passwords, API keys or full account numbers. Use the last 4 digits or an internal label; the server refuses anything that looks like a secret."

export const BASIS_TEXT: Record<string, string> = {
  history: "This customer shipped on this account before.",
  mixed: "This customer's orders went out on more than one account. Pick one, then clean them up on the Shipping accounts page.",
  reassigned: "Staff moved this customer to this account.",
  new: "New customer: no earlier order matches. Default is the active account with the fewest customers.",
  order: "This order is already on this account and no other order of the customer says otherwise. Moving it needs a reason.",
  backfill: "Recorded from a backfill file.",
}

export const REASON_TEXT: Record<string, string> = {
  customer: "same customer account",
  email: "same email",
  phone: "same phone",
  address: "same street, unit and ZIP",
  linked: "linked through another order of theirs",
}

export const accountLabel = (a: { title: string; carrier: string } | null | undefined) => (a ? `${a.title} (${a.carrier})` : "None")

export const orderLabel = (o: { display_id?: number | null; order_display_id?: number | null; order_id: string }) => {
  const n = o.display_id ?? o.order_display_id
  return n ? `#${n}` : o.order_id
}

export const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "short", day: "numeric" }) : "")

/**
 * The same rule the server applies (lib/shipping-accounts/matching.ts `decideAssignment`): only a brand-new customer
 * may go on any account freely; otherwise anything but the usable suggested account (the customer's account, or the
 * order's own current account when nothing else is known) needs a typed reason.
 */
export const needsReason = (s: { basis: string; usable: boolean; account: { id: string } | null }, chosen: string): boolean =>
  s.basis !== "new" && !!chosen && !(s.usable && chosen === s.account?.id)

/**
 * Every shipping accounts link: the darker interactive token (light #2563eb on white is 5.2:1; the base interactive blue
 * was 3.67:1), always underlined so a link inside text is not told apart by colour alone, and a thicker underline on
 * hover. `SHIPPING_TARGET_LINK` adds a 24 by 24 px minimum for links that sit next to each other (WCAG 2.5.8).
 */
export const SHIPPING_LINK = "text-ui-fg-interactive-hover underline underline-offset-2 hover:decoration-2"
export const SHIPPING_TARGET_LINK = `${SHIPPING_LINK} inline-flex min-h-6 min-w-6 items-center`
