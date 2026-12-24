import { toCsv } from "../../modules/affiliate/lib/csv"
import { accountMemberCounts, belongsTo, groupPeople, type AssignmentLite, type Person, type ReassignmentLite } from "./matching"

// Pure read models for the admin screens and the CSV exports. No digest ever leaves through a CSV.

export type AccountRecord = { id: string; title: string; carrier: string; nickname: string | null; reference: string | null; status: string; notes: string | null }

export type AccountSummary = AccountRecord & { order_count: number; customer_count: number; mixed_count: number }

export function accountSummaries(accounts: AccountRecord[], rows: AssignmentLite[], reassignments: ReassignmentLite[]): AccountSummary[] {
  const people = groupPeople(rows, reassignments)
  const counts = accountMemberCounts(people)
  return accounts.map((a) => {
    const mine = people.filter((p) => belongsTo(p, a.id))
    return {
      ...a,
      order_count: rows.filter((r) => r.account_id === a.id).length,
      customer_count: counts[a.id] ?? 0,
      mixed_count: mine.filter((p) => p.mixed).length,
    }
  })
}

/** The people whose CURRENT account includes this one: the list staff work through before retiring it. */
export function peopleOnAccount(accountId: string, rows: AssignmentLite[], reassignments: ReassignmentLite[]): Person[] {
  return groupPeople(rows, reassignments).filter((p) => p.current_account_ids.includes(accountId))
}

/** Everyone who belongs to the account: shipped on it before, or currently on it (also after a move with no order yet). */
export function peopleForAccount(accountId: string, rows: AssignmentLite[], reassignments: ReassignmentLite[]): Person[] {
  return groupPeople(rows, reassignments).filter((p) => belongsTo(p, accountId))
}

export type CustomerAccountEntry = {
  account_id: string
  title: string
  carrier: string
  status: string
  /** Orders of this customer that are on the account now. */
  orders: number
  /** Orders of this customer that were ever on the account (history, moved-away orders included). */
  history_orders: number
  first_at: string | null
  last_at: string | null
  /** The account is (one of) the customer's current account(s). */
  in_use: boolean
  /** The customer account is linked to it (module link). */
  linked: boolean
}

export type CustomerAccountView = {
  customer_id: string
  mixed: boolean
  current_account_ids: string[]
  accounts: CustomerAccountEntry[]
}

/**
 * Every account ever used for a registered customer: the union of the assignment history (superseded rows included)
 * and the customer's module links, with dates and counts from the history.
 */
export function customerAccounts(
  customerId: string,
  accounts: AccountRecord[],
  rows: AssignmentLite[],
  reassignments: ReassignmentLite[],
  opts: { history?: AssignmentLite[]; linked_ids?: string[] } = {}
): CustomerAccountView {
  const key = `customer:${customerId}`
  const person = groupPeople(rows, reassignments).find((p) => p.person_keys.includes(key))
  const ofCustomer = (r: AssignmentLite) => r.customer_id === customerId || r.order_customer_id === customerId
  const current = rows.filter(ofCustomer)
  const history = [...new Map([...(opts.history ?? []), ...rows].filter(ofCustomer).map((r) => [r.id, r])).values()]
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const ids = new Set<string>([...history.map((r) => r.account_id), ...(opts.linked_ids ?? [])])
  const currentIds = person?.current_account_ids ?? []
  const linked = new Set(opts.linked_ids ?? [])
  const list: CustomerAccountEntry[] = [...ids].map((account_id) => {
    const past = history.filter((r) => r.account_id === account_id)
    const times = past.map((r) => new Date(r.created_at).toISOString()).sort()
    const a = byId.get(account_id)
    return {
      account_id,
      title: a?.title ?? account_id,
      carrier: a?.carrier ?? "",
      status: a?.status ?? "unknown",
      orders: current.filter((r) => r.account_id === account_id).length,
      history_orders: new Set(past.map((r) => r.order_id)).size,
      first_at: times[0] ?? null,
      last_at: times[times.length - 1] ?? null,
      in_use: currentIds.includes(account_id),
      linked: linked.has(account_id),
    }
  })
  list.sort((x, y) => (x.first_at ?? "~").localeCompare(y.first_at ?? "~") || x.title.localeCompare(y.title))
  return {
    customer_id: customerId,
    mixed: person?.mixed ?? new Set(current.map((r) => r.account_id)).size > 1,
    current_account_ids: currentIds,
    accounts: list,
  }
}

export function accountsCsv(summaries: AccountSummary[]): string {
  return toCsv(
    ["id", "title", "carrier", "nickname", "reference", "status", "orders", "customers", "notes"],
    summaries.map((a) => [a.id, a.title, a.carrier, a.nickname ?? "", a.reference ?? "", a.status, a.order_count, a.customer_count, a.notes ?? ""])
  )
}

export type AssignmentRecord = AssignmentLite & {
  order_display_id: number | null
  match_basis: string
  match_reasons: string | null
  is_override: boolean
  reason: string | null
  source: string
  assigned_by: string | null
  superseded_at: string | Date | null
}

/** Every assignment, superseded ones included (the history). Match digests are deliberately left out. */
export function assignmentsCsv(rows: AssignmentRecord[], accounts: AccountRecord[]): string {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  return toCsv(
    ["assigned_at", "order_id", "order_number", "account_id", "account_title", "carrier", "customer_id", "order_customer_id", "match_basis", "match_reasons", "override", "reason", "source", "assigned_by", "superseded_at"],
    rows.map((r) => [
      new Date(r.created_at).toISOString(),
      r.order_id,
      r.order_display_id ?? "",
      r.account_id,
      byId.get(r.account_id)?.title ?? "",
      byId.get(r.account_id)?.carrier ?? "",
      r.customer_id ?? "",
      r.order_customer_id ?? "",
      r.match_basis,
      r.match_reasons ?? "",
      r.is_override ? "yes" : "no",
      r.reason ?? "",
      r.source,
      r.assigned_by ?? "",
      r.superseded_at ? new Date(r.superseded_at).toISOString() : "",
    ])
  )
}
