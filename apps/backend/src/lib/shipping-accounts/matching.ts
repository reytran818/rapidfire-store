import { personKeysOf, type KeyKind, type MatchKeys } from "./normalize"

// The rule: a customer always ships on the same shipping account. Pure functions over stored rows, unit tested.
//
// - Two orders belong to the same person when ANY key matches: customer id, normalised email, normalised phone, or
//   normalised shipping address (street + unit + ZIP). Matching follows other orders of the same person, so an order
//   that shares an email with order 1, where order 1 shares a phone with order 2, belongs to all three.
// - A person's account is the account their orders shipped on. Orders on two accounts = "mixed": both are shown.
// - An explicit staff reassignment (retire flow, or cleaning up a mixed customer) sets the person's account from then on;
//   only orders after it count towards "mixed".
// - A new person has no history: staff pick. The default offered is the active account with the fewest customers.

export type AccountLite = { id: string; title: string; status: string }

export type AssignmentLite = {
  id: string
  order_id: string
  account_id: string
  /** The order's own customer record (guest or registered). */
  order_customer_id: string | null
  /** The registered customer the order is linked to (the order's own, or one matched and confirmed by staff). */
  customer_id: string | null
  email_digest: string | null
  phone_digest: string | null
  address_digest: string | null
  created_at: string | Date
}

export type ReassignmentLite = {
  id: string
  person_keys: string[]
  from_account_id: string | null
  to_account_id: string
  created_at: string | Date
}

export type MatchReason = KeyKind | "linked"

export type AccountHistory = { account_id: string; orders: number; first_at: string; last_at: string }

export type Suggestion = {
  basis: "history" | "mixed" | "reassigned" | "new" | "order"
  suggested_account_id: string | null
  /** False when the suggested account is paused or retired: staff must pick another one and say why. */
  suggested_usable: boolean
  mixed: boolean
  /** Accounts that count now (after the latest reassignment). */
  current_account_ids: string[]
  /** Every account this person's orders ever shipped on. */
  accounts: AccountHistory[]
  matches: Array<{ assignment_id: string; order_id: string; account_id: string; reasons: MatchReason[] }>
  person_keys: string[]
  reassignment_id: string | null
}

const time = (value: string | Date): number => new Date(value).getTime()
const iso = (value: string | Date): string => new Date(value).toISOString()

/** Every key of a stored row, including the registered customer it is linked to. */
export function rowKeys(row: AssignmentLite): string[] {
  const keys = personKeysOf({ customer_id: row.order_customer_id, email_digest: row.email_digest, phone_digest: row.phone_digest, address_digest: row.address_digest })
  if (row.customer_id && row.customer_id !== row.order_customer_id) keys.push(`customer:${row.customer_id}`)
  return keys
}

const kindOf = (key: string): KeyKind => key.slice(0, key.indexOf(":")) as KeyKind

function history(rows: AssignmentLite[]): AccountHistory[] {
  const by = new Map<string, AccountHistory>()
  for (const r of rows) {
    const at = iso(r.created_at)
    const h = by.get(r.account_id)
    if (!h) by.set(r.account_id, { account_id: r.account_id, orders: 1, first_at: at, last_at: at })
    else {
      h.orders++
      if (at < h.first_at) h.first_at = at
      if (at > h.last_at) h.last_at = at
    }
  }
  return [...by.values()].sort((a, b) => b.orders - a.orders || (a.last_at < b.last_at ? 1 : -1))
}

type Current = { current_account_ids: string[]; mixed: boolean; reassignment: ReassignmentLite | null; leading: string | null }

/** Which accounts count now for a person, given their orders and the reassignments that name them. */
function currentFor(rows: AssignmentLite[], keys: Set<string>, reassignments: ReassignmentLite[]): Current {
  const mine = reassignments.filter((r) => r.person_keys.some((k) => keys.has(k))).sort((a, b) => time(b.created_at) - time(a.created_at))
  const latest = mine[0] ?? null
  const after = latest ? rows.filter((r) => time(r.created_at) > time(latest.created_at)) : rows
  const ids = new Set(after.map((r) => r.account_id))
  if (latest) ids.add(latest.to_account_id)
  const counts = history(after)
  const leading = latest && counts.every((c) => c.account_id === latest.to_account_id) ? latest.to_account_id : counts[0]?.account_id ?? latest?.to_account_id ?? null
  return { current_account_ids: [...ids].sort(), mixed: ids.size > 1, reassignment: latest, leading }
}

/** Active account with the fewest customers; ties go to the title first in the alphabet. */
export function defaultPick(accounts: AccountLite[], customerCounts: Record<string, number>): string | null {
  const active = accounts.filter((a) => a.status === "active")
  active.sort((a, b) => (customerCounts[a.id] ?? 0) - (customerCounts[b.id] ?? 0) || a.title.localeCompare(b.title))
  return active[0]?.id ?? null
}

/**
 * The suggestion for an order with these keys. `rows` are the CURRENT assignments of other orders (never the order's own
 * row). Matching follows the person's orders transitively; the reasons of a direct match name the keys that matched.
 */
export function suggestFor(keys: Partial<MatchKeys>, rows: AssignmentLite[], reassignments: ReassignmentLite[], accounts: AccountLite[]): Suggestion {
  const start = new Set(personKeysOf(keys))
  const known = new Set(start)
  const matched = new Map<string, MatchReason[]>()
  let grew = start.size > 0
  while (grew) {
    grew = false
    const frontier = new Set(known)
    for (const r of rows) {
      if (matched.has(r.id)) continue
      const rk = rowKeys(r)
      const hits = rk.filter((k) => frontier.has(k))
      if (!hits.length) continue
      const direct = rk.filter((k) => start.has(k)).map(kindOf)
      matched.set(r.id, direct.length ? [...new Set(direct)] : ["linked"])
      for (const k of rk) known.add(k)
      grew = true
    }
  }
  const group = rows.filter((r) => matched.has(r.id))
  const accountById = new Map(accounts.map((a) => [a.id, a]))
  if (!group.length) {
    const fresh = currentFor([], known, reassignments)
    if (fresh.reassignment) {
      const id = fresh.reassignment.to_account_id
      return { basis: "reassigned", suggested_account_id: id, suggested_usable: accountById.get(id)?.status === "active", mixed: false, current_account_ids: [id], accounts: [], matches: [], person_keys: [...known].sort(), reassignment_id: fresh.reassignment.id }
    }
    const pick = defaultPick(accounts, accountMemberCounts(groupPeople(rows, reassignments)))
    return { basis: "new", suggested_account_id: pick, suggested_usable: pick !== null, mixed: false, current_account_ids: [], accounts: [], matches: [], person_keys: [...known].sort(), reassignment_id: null }
  }
  const current = currentFor(group, known, reassignments)
  const basis: Suggestion["basis"] = current.mixed ? "mixed" : current.reassignment ? "reassigned" : "history"
  const suggested = current.leading
  return {
    basis,
    suggested_account_id: suggested,
    suggested_usable: !!suggested && accountById.get(suggested)?.status === "active",
    mixed: current.mixed,
    current_account_ids: current.current_account_ids,
    accounts: history(group),
    matches: group
      .sort((a, b) => time(b.created_at) - time(a.created_at))
      .map((r) => ({ assignment_id: r.id, order_id: r.order_id, account_id: r.account_id, reasons: matched.get(r.id)! })),
    person_keys: [...known].sort(),
    reassignment_id: current.reassignment?.id ?? null,
  }
}

export const MIN_REASON = 8

export type Decision = { ok: true; is_override: boolean; reason: string | null } | { ok: false; message: string }

/** Whether staff may put the order on `chosen`. Using another account than the customer's needs a typed reason. */
export function decideAssignment(suggestion: Suggestion, chosen: AccountLite, reason: string | null | undefined): Decision {
  if (chosen.status !== "active") return { ok: false, message: `${chosen.title} is ${chosen.status}. Choose an active account.` }
  const typed = (reason ?? "").trim().replace(/\s+/g, " ")
  const free = suggestion.basis === "new"
  const matchesCustomer = suggestion.suggested_usable && chosen.id === suggestion.suggested_account_id
  if (free || matchesCustomer) return { ok: true, is_override: false, reason: typed || null }
  if (typed.length < MIN_REASON) {
    return { ok: false, message: `This customer ships on another account. Type a reason (at least ${MIN_REASON} characters) to use ${chosen.title} instead.` }
  }
  return { ok: true, is_override: true, reason: typed.slice(0, 500) }
}

export type Person = {
  person_keys: string[]
  customer_ids: string[]
  order_ids: string[]
  accounts: AccountHistory[]
  current_account_ids: string[]
  current_account_id: string | null
  mixed: boolean
  last_at: string
}

/**
 * The one account-membership rule, shared by the account list and the default suggestion: a person belongs to an account
 * when any of their orders shipped on it OR it is their current account (moved there, also with no order since).
 */
export function belongsTo(p: Person, accountId: string): boolean {
  return p.accounts.some((h) => h.account_id === accountId) || p.current_account_ids.includes(accountId)
}

/** Customers (people) per account under `belongsTo`, each person counted once per account. */
export function accountMemberCounts(people: Person[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const p of people) {
    for (const id of new Set([...p.accounts.map((h) => h.account_id), ...p.current_account_ids])) counts[id] = (counts[id] ?? 0) + 1
  }
  return counts
}

/** Every person (connected orders), with their accounts and whether they are mixed. */
export function groupPeople(rows: AssignmentLite[], reassignments: ReassignmentLite[]): Person[] {
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    let node = x
    while (parent.get(node) !== root) {
      const next = parent.get(node)!
      parent.set(node, root)
      node = next
    }
    return root
  }
  const union = (a: string, b: string) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }
  for (const r of rows) {
    const node = `row:${r.id}`
    parent.set(node, node)
    for (const k of rowKeys(r)) {
      if (!parent.has(k)) parent.set(k, k)
      union(node, k)
    }
  }
  const groups = new Map<string, AssignmentLite[]>()
  for (const r of rows) {
    const root = find(`row:${r.id}`)
    const list = groups.get(root) ?? []
    list.push(r)
    groups.set(root, list)
  }
  const people: Person[] = []
  for (const list of groups.values()) {
    const keys = new Set(list.flatMap(rowKeys))
    const current = currentFor(list, keys, reassignments)
    const accounts = history(list)
    people.push({
      person_keys: [...keys].sort(),
      customer_ids: [...new Set(list.map((r) => r.customer_id).filter((v): v is string => !!v))].sort(),
      order_ids: list.map((r) => r.order_id),
      accounts,
      current_account_ids: current.current_account_ids,
      current_account_id: current.mixed ? null : current.leading,
      mixed: current.mixed,
      last_at: accounts.reduce((m, a) => (a.last_at > m ? a.last_at : m), ""),
    })
  }
  return people.sort((a, b) => (a.last_at < b.last_at ? 1 : -1))
}
