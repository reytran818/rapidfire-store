import { decideAssignment, groupPeople, MIN_REASON, suggestFor, type AccountLite, type AssignmentLite, type Person, type ReassignmentLite, type Suggestion } from "./matching"
import type { KeyedMatchKeys } from "./normalize"

// Pure decisions for the shipping account writes. The container side (service.ts) runs them on the state it reads
// INSIDE the feature-wide locked transaction (module service `withFeatureLock`), so two staff saving at the same moment
// can never both see "new customer" and put one person on two accounts.

export class PlanRefusal extends Error {
  constructor(message: string, readonly kind: "invalid" | "not_found" = "invalid") {
    super(message)
    this.name = "PlanRefusal"
  }
}

export type PlanAccount = AccountLite & { carrier?: string }
export type PlanRow = AssignmentLite & { match_key_id?: string | null; order_display_id?: number | null; is_override?: boolean }
export type PlanReassignment = ReassignmentLite & { match_key_id?: string | null }
export type PlanState = { accounts: PlanAccount[]; rows: PlanRow[]; reassignments: PlanReassignment[] }

const DIGEST_KINDS = ["email:", "phone:", "address:"]

/** Rows as matching sees them under `keyId`: digests made with another key (or the old unkeyed ones) are left out. */
export function forMatching<T extends PlanRow>(rows: T[], keyId: string | null): T[] {
  return rows.map((r) => (keyId && r.match_key_id === keyId ? r : { ...r, email_digest: null, phone_digest: null, address_digest: null }))
}

/** Reassignments as matching sees them under `keyId`: only their customer ids count when their digests are stale. */
export function reassignmentsForMatching<T extends PlanReassignment>(rows: T[], keyId: string | null): T[] {
  return rows.map((r) => (keyId && r.match_key_id === keyId ? r : { ...r, person_keys: r.person_keys.filter((k) => !DIGEST_KINDS.some((p) => k.startsWith(p))) }))
}

/**
 * When no other order says who this customer is, the order's OWN current account is the baseline: moving it elsewhere
 * is still an override that needs a reason. The baseline is never reported as earlier-order evidence.
 */
export function withOrderBaseline(s: Suggestion, own: { account_id: string } | null, accounts: AccountLite[]): Suggestion {
  if (!own || s.basis !== "new") return s
  const status = accounts.find((a) => a.id === own.account_id)?.status
  return { ...s, basis: "order", suggested_account_id: own.account_id, suggested_usable: status === "active", current_account_ids: [own.account_id] }
}

export type OrderFactsLite = { id: string; display_id: number | null; customer_id: string | null; has_account: boolean; keys: KeyedMatchKeys }

export type AssignRequest = {
  account_id: string
  reason?: string | null
  confirm_customer_id?: string | null
  actor: string | null
  source?: "staff" | "backfill"
}

export type AssignmentRowInput = {
  order_id: string
  order_display_id: number | null
  account_id: string
  order_customer_id: string | null
  customer_id: string | null
  email_digest: string | null
  phone_digest: string | null
  address_digest: string | null
  match_key_id: string
  match_basis: string
  match_reasons: string | null
  matched_order_id: string | null
  is_override: boolean
  reason: string | null
  source: "staff" | "backfill"
  assigned_by: string | null
}

export type AssignPlan<T extends PlanRow = PlanRow> =
  | { kind: "unchanged"; own: T; customer_id: string | null }
  | { kind: "write"; row: AssignmentRowInput; previous_id: string | null; previous_account_id: string | null; customer_id: string | null; is_override: boolean }

/** Registered customer ids found among the person's earlier orders (candidates for "this guest is that customer"). */
export function registeredInGroup(s: Suggestion, rows: AssignmentLite[]): string[] {
  const ids = new Set(s.matches.map((m) => m.assignment_id))
  return [...new Set(rows.filter((r) => ids.has(r.id) && r.customer_id).map((r) => r.customer_id as string))].sort()
}

/** The suggestion staff see for an order, from the state as it is now (shared by the order view and the write). */
export function suggestionForOrder<T extends PlanRow>(st: PlanState & { rows: T[] }, facts: OrderFactsLite) {
  const keyId = facts.keys.key_id
  const rows = forMatching(st.rows, keyId)
  const own = rows.find((r) => r.order_id === facts.id) ?? null
  const others = rows.filter((r) => r.order_id !== facts.id)
  const raw = suggestFor(facts.keys, others, reassignmentsForMatching(st.reassignments, keyId), st.accounts)
  return { suggestion: withOrderBaseline(raw, own, st.accounts), raw, own, others }
}

export function planAssignment<T extends PlanRow>(st: PlanState & { rows: T[] }, facts: OrderFactsLite, req: AssignRequest): AssignPlan<T> {
  const chosen = st.accounts.find((a) => a.id === req.account_id)
  if (!chosen) throw new PlanRefusal("Shipping account not found", "not_found")
  const { suggestion, raw, own, others } = suggestionForOrder(st, facts)
  const backfill = req.source === "backfill"
  if (backfill && own && own.account_id !== chosen.id) {
    const title = st.accounts.find((a) => a.id === own.account_id)?.title ?? own.account_id
    throw new PlanRefusal(`Order ${facts.display_id ?? facts.id} is already on ${title}. Change it on the order page instead.`)
  }
  const decision = backfill ? ({ ok: true as const, is_override: false, reason: req.reason ?? null }) : decideAssignment(suggestion, chosen, req.reason)
  if (!decision.ok) throw new PlanRefusal(decision.message)

  let customerId: string | null = facts.has_account ? facts.customer_id : null
  if (!facts.has_account && req.confirm_customer_id) {
    if (!registeredInGroup(raw, others).includes(req.confirm_customer_id)) {
      throw new PlanRefusal("That customer account does not match this order's email, phone, address or earlier orders.")
    }
    customerId = req.confirm_customer_id
  } else if (!facts.has_account && own?.customer_id) {
    customerId = own.customer_id
  }
  const ownRaw: T | null = own ? (st.rows.find((r) => r.id === own.id) as T) : null
  if (ownRaw && ownRaw.account_id === chosen.id && ownRaw.customer_id === customerId && ownRaw.match_key_id === facts.keys.key_id) {
    return { kind: "unchanged", own: ownRaw, customer_id: customerId }
  }
  // Evidence comes from OTHER orders only; the order's own account (the baseline) is never a match.
  const first = raw.matches[0]
  const keepOverride = ownRaw && ownRaw.account_id === chosen.id ? !!ownRaw.is_override : decision.is_override
  return {
    kind: "write",
    previous_id: ownRaw?.id ?? null,
    previous_account_id: ownRaw?.account_id ?? null,
    customer_id: customerId,
    is_override: keepOverride,
    row: {
      order_id: facts.id,
      order_display_id: facts.display_id,
      account_id: chosen.id,
      order_customer_id: facts.customer_id,
      customer_id: customerId,
      email_digest: facts.keys.email_digest,
      phone_digest: facts.keys.phone_digest,
      address_digest: facts.keys.address_digest,
      match_key_id: facts.keys.key_id,
      match_basis: backfill ? "backfill" : suggestion.basis,
      match_reasons: first ? first.reasons.join(",") : null,
      matched_order_id: first?.order_id ?? null,
      is_override: keepOverride,
      reason: ownRaw && ownRaw.account_id === chosen.id ? (ownRaw as PlanRow & { reason?: string | null }).reason ?? decision.reason : decision.reason,
      source: backfill ? "backfill" : "staff",
      assigned_by: req.actor,
    },
  }
}

/** A stable handle for a person in the admin (the first order id of the group); the keys themselves stay server side. */
export const personIdOf = (p: Person) => [...p.order_ids].sort()[0]

export type ReassignRequest = { person_id: string; to_account_id: string; reason: string; actor: string | null }

export type ReassignPlan = {
  person_keys: string[]
  customer_ids: string[]
  match_key_id: string | null
  from_account_id: string | null
  to_account_id: string
  reason: string
  created_by: string | null
}

/** Explicit move of a person to another account, decided on the locked state. */
export function planReassignment(st: PlanState, keyId: string | null, req: ReassignRequest): ReassignPlan {
  const to = st.accounts.find((a) => a.id === req.to_account_id)
  if (!to) throw new PlanRefusal("Shipping account not found", "not_found")
  if (to.status !== "active") throw new PlanRefusal(`${to.title} is ${to.status}. Choose an active account.`)
  const reason = (req.reason ?? "").trim().replace(/\s+/g, " ")
  if (reason.length < MIN_REASON) throw new PlanRefusal(`Type a reason (at least ${MIN_REASON} characters) for moving this customer.`)
  const people = groupPeople(forMatching(st.rows, keyId), reassignmentsForMatching(st.reassignments, keyId))
  const person = people.find((p) => personIdOf(p) === req.person_id)
  if (!person) throw new PlanRefusal("Customer not found on any shipping account", "not_found")
  if (!person.mixed && person.current_account_id === to.id) throw new PlanRefusal(`This customer already ships on ${to.title}.`)
  return {
    person_keys: person.person_keys,
    customer_ids: person.customer_ids,
    match_key_id: keyId,
    from_account_id: person.mixed ? null : person.current_account_id,
    to_account_id: to.id,
    reason: reason.slice(0, 500),
    created_by: req.actor,
  }
}
