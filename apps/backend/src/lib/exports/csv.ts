import type { AudienceMember, ConsentLookup } from "../campaigns/audience"
import { toCsv } from "../lab-data/csv"
import { money } from "../reports/csv"
import { isCounted } from "../reports/summarize"
import { METHOD_LABELS, type OrderFact } from "../reports/types"

// CSV exports beyond the core product/order export: customers (with lifetime
// numbers) and an order list with ship-to city/state. They contain personal
// data, so the routes demand an explicit acknowledgement and are admin-only;
// every cell passes the formula guard in toCsv.

export type CustomerRow = {
  id: string
  email: string | null
  first_name: string | null
  last_name: string | null
  phone: string | null
  has_account: boolean
  created_at: string
  tier: string | null
}

export const CUSTOMER_COLUMNS = [
  "customer_id",
  "email",
  "first_name",
  "last_name",
  "phone",
  "has_account",
  "created",
  "loyalty_tier",
  "paid_orders",
  "lifetime_revenue",
  "last_paid_order",
  "marketing_consent",
  "suppressed",
]

export function customersCsv(
  customers: readonly CustomerRow[],
  facts: readonly OrderFact[],
  opts: { exclude_testers: boolean; tester_customer_ids?: ReadonlySet<string>; consent: ConsentLookup }
): string {
  const stats = new Map<string, { orders: number; cents: number; last: string }>()
  for (const f of facts) {
    if (!f.buyer_key?.startsWith("c:") || !isCounted(f)) continue
    const id = f.buyer_key.slice(2)
    const s = stats.get(id) ?? { orders: 0, cents: 0, last: "" }
    s.orders++
    s.cents += Math.max(0, f.total_cents - f.refunded_cents)
    if (f.day > s.last) s.last = f.day
    stats.set(id, s)
  }
  const testerIds = new Set([
    ...facts.filter((f) => f.tester && f.buyer_key?.startsWith("c:")).map((f) => (f.buyer_key as string).slice(2)),
    ...(opts.tester_customer_ids ?? []),
  ])
  const rows = customers
    .filter((c) => !(opts.exclude_testers && testerIds.has(c.id)))
    .map((c) => {
      const s = stats.get(c.id)
      const consent = opts.consent(c.email)
      return [
        c.id,
        c.email ?? "",
        c.first_name ?? "",
        c.last_name ?? "",
        c.phone ?? "",
        c.has_account ? "yes" : "no",
        c.created_at.slice(0, 10),
        c.tier ?? "",
        s?.orders ?? 0,
        money(s?.cents ?? 0),
        s?.last ?? "",
        consent.marketing,
        consent.suppressed ? "yes" : "no",
      ]
    })
  return toCsv([CUSTOMER_COLUMNS, ...rows])
}

/**
 * The opted-in audience: customer id and email of every address with confirmed marketing consent that is not
 * suppressed (the same list the campaign page counts and sends to). Preferences made by a guest have no customer id.
 */
export function audienceCsv(members: readonly AudienceMember[]): string {
  return toCsv([["customer_id", "email"], ...members.map((m) => [m.customer_id ?? "", m.email])])
}

export type OrderExportRow = {
  fact: OrderFact
  email: string | null
  ship_name: string | null
  ship_city: string | null
  ship_state: string | null
  ship_postal: string | null
  items: string
}

export const ORDER_COLUMNS = [
  "date",
  "order",
  "status",
  "payment",
  "payment_method",
  "total",
  "refunded",
  "origin",
  "email",
  "ship_to_name",
  "city",
  "state",
  "postal_code",
  "items",
]

export function ordersExportCsv(rows: readonly OrderExportRow[]): string {
  return toCsv([
    ORDER_COLUMNS,
    ...rows.map((r) => [
      r.fact.day,
      r.fact.number,
      r.fact.status,
      r.fact.paid ? "paid" : "unpaid",
      METHOD_LABELS[r.fact.method],
      money(r.fact.total_cents),
      money(r.fact.refunded_cents),
      r.fact.legacy ? "imported" : "store",
      r.email ?? "",
      r.ship_name ?? "",
      r.ship_city ?? "",
      r.ship_state ?? "",
      r.ship_postal ?? "",
      r.items,
    ]),
  ])
}
