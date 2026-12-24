import type { Context } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { SHIPPING_ACCOUNT_MODULE } from "../../modules/shipping-account"
import type ShippingAccountModuleService from "../../modules/shipping-account/service"
import { assignShippingAccountWorkflow, reassignShippingCustomerWorkflow, repairShippingAccountLinksWorkflow } from "../../workflows/shipping-accounts"
import { LINK_REPAIR_CODE, LinkRepairError, type LinkRepairOutput, type LinkScope } from "../../workflows/shipping-accounts/steps"
import { parseAccountInput, SECRET_REFUSAL } from "./account-input"
import { groupPeople, MIN_REASON, type AssignmentLite, type Person, type ReassignmentLite } from "./matching"
import { keysForOrder, matchKeyFrom, MatchKeyMissingError, normalisePhone, type KeyedMatchKeys, type MatchKeyConfig } from "./normalize"
import { forMatching, personIdOf, reassignmentsForMatching, registeredInGroup, suggestionForOrder, type AssignRequest, type OrderFactsLite } from "./plan"
import { accountSummaries, customerAccounts, peopleForAccount, peopleOnAccount, type AccountRecord, type AssignmentRecord } from "./views"

// Container side of the shipping accounts feature: loads rows, runs the pure rules (matching.ts, plan.ts, views.ts) and
// writes through the workflows. Rows are the source of truth; links are re-derived from them after every write
// (`syncLinks`), and a failure leaves a durable "links pending" marker staff can repair. Every write decides on the state it reads INSIDE the feature-wide
// locked transaction (module service `withFeatureLock`). Routes and the backfill script call only these functions.

type Container = { resolve<T = unknown>(key: string): T }
type Query = { graph(input: unknown): Promise<{ data: Array<Record<string, unknown>> }> }

export const DEFAULT_RULE = "New customers default to the active account with the fewest customers. Staff may pick another."

const svc = (c: Container) => c.resolve<ShippingAccountModuleService>(SHIPPING_ACCOUNT_MODULE)
const query = (c: Container) => c.resolve<Query>(ContainerRegistrationKeys.QUERY)
const fail = (message: string, type: string = MedusaError.Types.INVALID_DATA) => new MedusaError(type as never, message)

const ALL = { take: null } as const

/** The matching key from the environment (read per call, so tests and a restart pick up changes). */
export const matchKey = (): MatchKeyConfig => matchKeyFrom(process.env)

/** Matching (assigning, searching, moving customers) refuses to run without the key: no unkeyed fallback. */
function requireKey(): Extract<MatchKeyConfig, { ok: true }> {
  const key = matchKey()
  if (!key.ok) throw fail(key.message, MedusaError.Types.NOT_ALLOWED)
  return key
}

const keyIdOf = (key: MatchKeyConfig) => (key.ok ? key.id : null)

export async function loadAccounts(c: Container, ctx?: Context): Promise<AccountRecord[]> {
  const rows = await svc(c).listShippingAccounts({}, { ...ALL, order: { title: "ASC" } }, ctx)
  return rows as unknown as AccountRecord[]
}

export async function loadCurrentRows(c: Container): Promise<AssignmentRecord[]> {
  return (await svc(c).listShippingAssignments({ superseded_at: null }, { ...ALL, order: { created_at: "ASC" } })) as unknown as AssignmentRecord[]
}

type StoredReassignment = ReassignmentLite & { match_key_id: string | null }

export async function loadReassignments(c: Container): Promise<StoredReassignment[]> {
  const rows = await svc(c).listShippingReassignments({}, ALL)
  return rows.map((r) => ({ id: r.id, person_keys: (r.person_keys as unknown as string[]) ?? [], from_account_id: r.from_account_id, to_account_id: r.to_account_id, created_at: r.created_at, match_key_id: (r as { match_key_id?: string | null }).match_key_id ?? null }))
}

/** Rows and reassignments as matching sees them now (digests of another key, or no key at all, are left out). */
async function loadMatchingState(c: Container) {
  const key = matchKey()
  const [accounts, stored, storedRe] = await Promise.all([loadAccounts(c), loadCurrentRows(c), loadReassignments(c)])
  return { key, accounts, rows: forMatching(stored, keyIdOf(key)), reassignments: reassignmentsForMatching(storedRe, keyIdOf(key)) }
}

const hasDigest = (r: { email_digest?: string | null; phone_digest?: string | null; address_digest?: string | null }) => !!(r.email_digest || r.phone_digest || r.address_digest)

export type MatchingHealth = { ready: boolean; message: string | null; key_id: string | null; stale_rows: number; stale_reassignments: number }

/** Whether customer matching can run, and how many stored digests were made with another key (they need a rehash). */
export async function matchingHealth(c: Container): Promise<MatchingHealth> {
  const key = matchKey()
  const keyId = keyIdOf(key)
  const [all, re] = await Promise.all([
    svc(c).listShippingAssignments({}, { ...ALL, select: ["id", "email_digest", "phone_digest", "address_digest", "match_key_id"] }),
    loadReassignments(c),
  ])
  const staleRows = (all as Array<{ match_key_id?: string | null } & Parameters<typeof hasDigest>[0]>).filter((r) => hasDigest(r) && r.match_key_id !== keyId).length
  const staleRe = re.filter((r) => r.match_key_id !== keyId && r.person_keys.some((k) => !k.startsWith("customer:"))).length
  const message = !key.ok
    ? key.message
    : staleRows || staleRe
      ? `${staleRows + staleRe} stored match record(s) were made with another key and are ignored for matching. Run the backfill script with --rehash.`
      : null
  return { ready: key.ok, message, key_id: keyId, stale_rows: staleRows, stale_reassignments: staleRe }
}

type OrderFacts = OrderFactsLite & { created_at: string | null }

const ORDER_FIELDS = ["id", "display_id", "email", "customer_id", "created_at", "customer.id", "customer.has_account", "customer.phone", "shipping_address.address_1", "shipping_address.address_2", "shipping_address.postal_code", "shipping_address.phone"]

type OrderRow = { id: string; display_id?: number | null; email?: string | null; customer_id?: string | null; created_at?: string; customer?: { has_account?: boolean; phone?: string | null } | null; shipping_address?: Record<string, string | null> | null }

const factsOf = (o: OrderRow, key: MatchKeyConfig): OrderFacts => ({
  id: o.id,
  display_id: o.display_id ?? null,
  customer_id: o.customer_id ?? null,
  has_account: !!o.customer?.has_account,
  keys: keysForOrder({ customer_id: o.customer_id, email: o.email, phone: o.customer?.phone ?? null, shipping_address: o.shipping_address }, key),
  created_at: o.created_at ?? null,
})

export async function loadOrderFacts(c: Container, orderId: string, key: MatchKeyConfig): Promise<OrderFacts> {
  const { data } = await query(c).graph({ entity: "order", fields: ORDER_FIELDS, filters: { id: orderId } })
  const o = data[0] as OrderRow | undefined
  if (!o) throw fail("Order not found", MedusaError.Types.NOT_FOUND)
  return factsOf(o, key)
}

export async function orderView(c: Container, orderId: string) {
  const key = matchKey()
  const [health, accounts, stored, storedRe, history, exists] = await Promise.all([
    matchingHealth(c),
    loadAccounts(c),
    loadCurrentRows(c),
    loadReassignments(c),
    svc(c).listShippingAssignments({ order_id: orderId }, { ...ALL, order: { created_at: "DESC" }, withDeleted: false }),
    query(c).graph({ entity: "order", fields: ORDER_FIELDS, filters: { id: orderId } }),
  ])
  const o = exists.data[0] as OrderRow | undefined
  if (!o) throw fail("Order not found", MedusaError.Types.NOT_FOUND)
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const current = (history as unknown as AssignmentRecord[]).find((h) => !h.superseded_at) ?? null
  const label = (id: string | null) => (id ? { id, title: byId.get(id)?.title ?? id, carrier: byId.get(id)?.carrier ?? "", status: byId.get(id)?.status ?? "unknown" } : null)
  const base = {
    order: { id: o.id, display_id: o.display_id ?? null, customer_id: o.customer_id ?? null, has_account: !!o.customer?.has_account },
    current: current ? { ...publicAssignment(current), account: label(current.account_id) } : null,
    history: (history as unknown as AssignmentRecord[]).map((h) => ({ ...publicAssignment(h), account: label(h.account_id) })),
    links_pending: (history as unknown as Array<{ links_pending_at?: unknown }>).some((h) => !!h.links_pending_at),
    accounts: accounts.map((a) => ({ id: a.id, title: a.title, carrier: a.carrier, status: a.status })),
    rules: { min_reason: MIN_REASON, default_rule: DEFAULT_RULE },
    matching: health,
  }
  if (!key.ok) return { ...base, suggestion: null, matched_customers: [] as string[] }
  const facts = factsOf(o, key)
  const { suggestion, raw, others } = suggestionForOrder({ accounts, rows: stored, reassignments: storedRe }, facts)
  return {
    ...base,
    suggestion: {
      basis: suggestion.basis,
      account: label(suggestion.suggested_account_id),
      usable: suggestion.suggested_usable,
      mixed: suggestion.mixed,
      current_accounts: suggestion.current_account_ids.map(label),
      accounts: suggestion.accounts.map((h) => ({ ...h, account: label(h.account_id) })),
      matches: suggestion.matches.slice(0, 20).map((m) => ({ ...m, display_id: stored.find((r) => r.id === m.assignment_id)?.order_display_id ?? null, account: label(m.account_id) })),
      match_count: suggestion.matches.length,
    },
    matched_customers: facts.has_account ? [] : registeredInGroup(raw, others),
  }
}

/** Assignment fields safe for the admin screens (no digests, no key id). */
export function publicAssignment(r: AssignmentRecord) {
  return {
    id: r.id,
    order_id: r.order_id,
    order_display_id: r.order_display_id,
    account_id: r.account_id,
    customer_id: r.customer_id,
    order_customer_id: r.order_customer_id,
    match_basis: r.match_basis,
    match_reasons: r.match_reasons ? r.match_reasons.split(",") : [],
    is_override: r.is_override,
    reason: r.reason,
    source: r.source,
    assigned_by: r.assigned_by,
    created_at: r.created_at,
    superseded_at: r.superseded_at,
  }
}

export type AssignInput = AssignRequest & { order_id: string }

/** Puts the order on an account. The decision is repeated on the locked state inside the workflow's first step. */
export async function assignOrder(c: Container, input: AssignInput) {
  const key = requireKey()
  const facts = await loadOrderFacts(c, input.order_id, key)
  const { result } = await assignShippingAccountWorkflow(c as never).run({
    input: {
      facts: { id: facts.id, display_id: facts.display_id, customer_id: facts.customer_id, has_account: facts.has_account, keys: facts.keys },
      request: { account_id: input.account_id, reason: input.reason ?? null, confirm_customer_id: input.confirm_customer_id ?? null, actor: input.actor, source: input.source ?? "staff" },
    },
  })
  // Always re-derive the links, an unchanged retry included: an earlier write may have saved the row but failed the
  // link (marker still set), and the repair is idempotent, so `links` reports the real state, never a stale "ok".
  const links = await syncLinks(c, { order_ids: [input.order_id] }, `order=${input.order_id}`)
  return { assignment: publicAssignment(result.assignment as unknown as AssignmentRecord), unchanged: result.unchanged, is_override: result.is_override, links }
}

type Logger = { warn(msg: string): void }

/**
 * After a row write: make the links match the rows for this scope. The row is already saved; a failure is reported to
 * the caller (`needs_repair`) and logged with ids and a code only, and the row's marker stays for the Repair links action.
 */
async function syncLinks(c: Container, scope: LinkScope, label: string): Promise<"ok" | "needs_repair"> {
  try {
    await repairShippingLinks(c, scope)
    return "ok"
  } catch (e) {
    // A fixed code, or the error's class/type name (never its message, which can quote data).
    const kind = String((e as { type?: unknown })?.type ?? (e as Error)?.name ?? "error").replace(/[^A-Za-z_]/g, "").slice(0, 40)
    // The workflow engine can hand back a copy of the step's error, so the fixed code is also read from its message.
    const fixed = e instanceof LinkRepairError ? e.code : LINK_REPAIR_CODE.exec(String((e as Error)?.message ?? ""))?.[1]
    const code = fixed ?? `repair_failed_${kind}`
    let logger: Logger | undefined
    try {
      logger = c.resolve<Logger>(ContainerRegistrationKeys.LOGGER)
    } catch {
      logger = undefined
    }
    ;(logger ?? console).warn(`[shipping-accounts] SHIPPING LINKS NEED REPAIR ${label} code=${code}`)
    return "needs_repair"
  }
}

/** Re-derives the order and customer links from the rows. No scope = every row still marked pending. Throws on failure. */
export async function repairShippingLinks(c: Container, scope: LinkScope | null = null): Promise<LinkRepairOutput> {
  const { result } = await repairShippingAccountLinksWorkflow(c as never).run({ input: { scope } })
  return result as LinkRepairOutput
}

/** Rows whose links still need repair (counts and order ids only). */
export async function pendingLinks(c: Container): Promise<{ count: number; order_ids: string[]; reassignments: number }> {
  const s = svc(c)
  const [rows, re] = await Promise.all([s.listShippingAssignments({}, ALL), s.listShippingReassignments({}, ALL)])
  const a = rows.filter((r) => (r as { links_pending_at?: unknown }).links_pending_at)
  const r = re.filter((x) => (x as { links_pending_at?: unknown }).links_pending_at)
  return { count: a.length + r.length, order_ids: [...new Set(a.map((x) => x.order_id))], reassignments: r.length }
}

export async function listView(c: Container) {
  const [{ accounts, rows, reassignments }, health, links] = await Promise.all([loadMatchingState(c), matchingHealth(c), pendingLinks(c)])
  const people = groupPeople(rows, reassignments)
  return { accounts: accountSummaries(accounts, rows, reassignments), mixed_count: people.filter((p) => p.mixed).length, people_count: people.length, default_rule: DEFAULT_RULE, matching: health, links_pending: links.count }
}

function personView(p: Person, rows: AssignmentRecord[], byId: Map<string, AccountRecord>) {
  const label = (id: string) => ({ id, title: byId.get(id)?.title ?? id, carrier: byId.get(id)?.carrier ?? "", status: byId.get(id)?.status ?? "unknown" })
  const orders = rows.filter((r) => p.order_ids.includes(r.order_id))
  return {
    person_id: personIdOf(p),
    customer_ids: p.customer_ids,
    guest: p.customer_ids.length === 0,
    mixed: p.mixed,
    current_accounts: p.current_account_ids.map(label),
    accounts: p.accounts.map((h) => ({ ...h, account: label(h.account_id) })),
    orders: orders.slice(-50).reverse().map((r) => ({ order_id: r.order_id, display_id: r.order_display_id, account_id: r.account_id, at: r.created_at })),
    order_count: orders.length,
    last_at: p.last_at,
    match_kinds: [...new Set(p.person_keys.map((k) => k.slice(0, k.indexOf(":"))))].sort(),
  }
}

export async function accountView(c: Container, accountId: string) {
  const { accounts, rows, reassignments } = await loadMatchingState(c)
  const account = accounts.find((a) => a.id === accountId)
  if (!account) throw fail("Shipping account not found", MedusaError.Types.NOT_FOUND)
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const summary = accountSummaries([account], rows, reassignments)[0]
  // Everyone who shipped on it OR was moved onto it (a move with no order yet still makes it their account).
  const people = peopleForAccount(accountId, rows, reassignments)
  const onIt = new Set(peopleOnAccount(accountId, rows, reassignments).map(personIdOf))
  return {
    account: summary,
    orders: rows.filter((r) => r.account_id === accountId).reverse().slice(0, 200).map(publicAssignment),
    customers: people.map((p) => ({ ...personView(p, rows, byId), current_on_this: onIt.has(personIdOf(p)) })),
    to_reassign: account.status === "retired" ? onIt.size : 0,
    other_accounts: accounts.filter((a) => a.id !== accountId && a.status === "active").map((a) => ({ id: a.id, title: a.title, carrier: a.carrier })),
  }
}

export async function mixedView(c: Container) {
  const { accounts, rows, reassignments } = await loadMatchingState(c)
  const byId = new Map(accounts.map((a) => [a.id, a]))
  return { people: groupPeople(rows, reassignments).filter((p) => p.mixed).map((p) => personView(p, rows, byId)) }
}

/** Search people by customer id, email, phone or order number. Email and phone are digested, never stored or echoed. */
export async function searchPeople(c: Container, q: string) {
  const key = requireKey()
  const { accounts, rows, reassignments } = await loadMatchingState(c)
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const text = q.trim()
  const wanted = new Set<string>()
  const orderIds = new Set<string>()
  if (/^cus_[A-Za-z0-9]+$/.test(text)) wanted.add(`customer:${text}`)
  if (text.includes("@")) {
    const k = keysForOrder({ email: text }, key)
    if (k.email_digest) wanted.add(`email:${k.email_digest}`)
  }
  const digits = text.replace(/^#/, "")
  if (/^\d{1,10}$/.test(digits)) for (const r of rows) if (r.order_display_id === Number(digits)) orderIds.add(r.order_id)
  if (/^order_[A-Za-z0-9]+$/.test(text)) orderIds.add(text)
  if (normalisePhone(text) && !text.includes("@")) {
    const k = keysForOrder({ phone: text }, key)
    if (k.phone_digest) wanted.add(`phone:${k.phone_digest}`)
  }
  const people = groupPeople(rows, reassignments).filter((p) => p.person_keys.some((k) => wanted.has(k)) || p.order_ids.some((id) => orderIds.has(id)))
  return { people: people.slice(0, 50).map((p) => personView(p, rows, byId)) }
}

/** Every account ever used for this customer: assignment history (moved-away orders included) plus the module links. */
export async function customerView(c: Container, customerId: string) {
  const s = svc(c)
  const [{ accounts, rows, reassignments }, own, linkedVia] = await Promise.all([
    loadMatchingState(c),
    Promise.all([
      s.listShippingAssignments({ customer_id: customerId }, ALL),
      s.listShippingAssignments({ order_customer_id: customerId }, ALL),
    ]),
    query(c).graph({ entity: "customer", fields: ["id", "shipping_accounts.id", "shipping_accounts.title", "shipping_accounts.carrier", "shipping_accounts.status"], filters: { id: customerId } }),
  ])
  const linked = (((linkedVia.data[0]?.shipping_accounts as Array<Record<string, string> | null> | undefined) ?? []).filter(Boolean) as Array<Record<string, string>>).map((a) => ({ id: a.id, title: a.title, carrier: a.carrier, status: a.status }))
  const history = [...own[0], ...own[1]] as unknown as AssignmentLite[]
  const view = customerAccounts(customerId, accounts, rows, reassignments, { history, linked_ids: linked.map((a) => a.id) })
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const pendingRe = (await s.listShippingReassignments({}, ALL)).some((r) => !!(r as { links_pending_at?: unknown }).links_pending_at && Array.isArray(r.customer_ids) && (r.customer_ids as unknown[]).includes(customerId))
  const links_pending = [...own[0], ...own[1]].some((r) => !!(r as { links_pending_at?: unknown }).links_pending_at) || pendingRe
  return { ...view, linked_accounts: linked, current_accounts: view.current_account_ids.map((id) => ({ id, title: byId.get(id)?.title ?? id })), links_pending }
}

export type ReassignInput = { person_id: string; to_account_id: string; reason: string; actor: string | null }

/** Explicit staff decision: this person ships on `to_account_id` from now on (retire flow, mixed clean-up). */
export async function reassignPerson(c: Container, input: ReassignInput) {
  const key = requireKey()
  const { result } = await reassignShippingCustomerWorkflow(c as never).run({ input: { request: input, key_id: key.id } })
  const links = await syncLinks(c, { reassignment_ids: [result.id] }, `reassignment=${result.id}`)
  return { reassignment: { id: result.id, to_account_id: result.to_account_id, from_account_id: result.from_account_id, customer_ids: result.customer_ids }, links }
}

function assertTitleFree(all: AccountRecord[], title: string, exceptId: string | null) {
  if (all.some((a) => a.id !== exceptId && a.title.toLowerCase() === title.toLowerCase())) throw fail(`An account titled "${title}" already exists. Titles must be unique.`)
}

export async function createAccount(c: Container, body: unknown, actor: string | null) {
  const parsed = parseAccountInput(body, "create")
  if (!parsed.ok) throw fail(parsed.message)
  const s = svc(c)
  const created = await s.withFeatureLock(async (ctx) => {
    assertTitleFree(await loadAccounts(c, ctx), parsed.value.title!, null)
    return await s.createShippingAccounts({ ...parsed.value, created_by: actor, updated_by: actor } as never, ctx)
  })
  return created as unknown as AccountRecord
}

/** Edits an account. Title and status changes are checked and written under the feature-wide lock. */
export async function updateAccount(c: Container, id: string, body: unknown, actor: string | null) {
  const parsed = parseAccountInput(body, "update")
  if (!parsed.ok) throw fail(parsed.message)
  const s = svc(c)
  const { before, updated } = await s.withFeatureLock(async (ctx) => {
    const accounts = await loadAccounts(c, ctx)
    const before = accounts.find((a) => a.id === id)
    if (!before) throw fail("Shipping account not found", MedusaError.Types.NOT_FOUND)
    if (parsed.value.title) assertTitleFree(accounts, parsed.value.title, id)
    const updated = (await s.updateShippingAccounts({ id, ...parsed.value, updated_by: actor } as never, ctx)) as unknown as AccountRecord
    return { before, updated }
  })
  let toReassign = 0
  if (updated.status === "retired") {
    const { rows, reassignments } = await loadMatchingState(c)
    toReassign = peopleOnAccount(id, rows, reassignments).length
  }
  return { account: updated, before_status: before.status, to_reassign: toReassign }
}

export type RehashSummary = { stale_rows: number; recomputed: number; order_missing: number; stale_reassignments: number; reassignments_rewritten: number; written: boolean }

/**
 * Recomputes the match digests of rows made with another key (or the old unkeyed ones) from the orders themselves, and
 * maps the person keys of explicit moves through the same old -> new table. Dry run unless `confirm`.
 */
export async function rehashDigests(c: Container, opts: { confirm: boolean; batch?: number }): Promise<RehashSummary> {
  const key = requireKey()
  const s = svc(c)
  const all = (await s.listShippingAssignments({}, ALL)) as unknown as Array<AssignmentRecord & { match_key_id: string | null }>
  const stale = all.filter((r) => r.match_key_id !== key.id)
  const orderIds = [...new Set(stale.map((r) => r.order_id))]
  const facts = new Map<string, KeyedMatchKeys>()
  const size = opts.batch ?? 200
  for (let i = 0; i < orderIds.length; i += size) {
    const { data } = await query(c).graph({ entity: "order", fields: ORDER_FIELDS, filters: { id: orderIds.slice(i, i + size) } })
    for (const o of data as OrderRow[]) facts.set(o.id, factsOf(o, key).keys)
  }
  const mapping = new Map<string, string>()
  const updates = stale.map((r) => {
    const k = facts.get(r.order_id)
    const next = { email_digest: k?.email_digest ?? null, phone_digest: k?.phone_digest ?? null, address_digest: k?.address_digest ?? null }
    for (const kind of ["email", "phone", "address"] as const) {
      const old = r[`${kind}_digest`]
      const now = next[`${kind}_digest`]
      if (old && now) mapping.set(`${kind}:${old}`, `${kind}:${now}`)
    }
    return { id: r.id, ...next, match_key_id: key.id }
  })
  const reassignments = (await loadReassignments(c)).filter((r) => r.match_key_id !== key.id)
  const reUpdates = reassignments.map((r) => ({
    id: r.id,
    person_keys: [...new Set(r.person_keys.flatMap((k) => (k.startsWith("customer:") ? [k] : mapping.has(k) ? [mapping.get(k)!] : [])))].sort(),
    match_key_id: key.id,
  }))
  if (opts.confirm && (updates.length || reUpdates.length)) {
    await s.withFeatureLock(async (ctx) => {
      for (let i = 0; i < updates.length; i += size) await s.updateShippingAssignments(updates.slice(i, i + size), ctx)
      for (const u of reUpdates) await s.updateShippingReassignments({ ...u, person_keys: u.person_keys as unknown as Record<string, unknown> }, ctx)
    })
  }
  return {
    stale_rows: stale.length,
    recomputed: updates.filter((u) => facts.has(stale.find((r) => r.id === u.id)!.order_id)).length,
    order_missing: stale.filter((r) => !facts.has(r.order_id)).length,
    stale_reassignments: reassignments.length,
    reassignments_rewritten: reUpdates.length,
    written: opts.confirm,
  }
}

export { MatchKeyMissingError, SECRET_REFUSAL }
