import type { Context } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import { planAssignment, planReassignment, PlanRefusal, type AssignRequest, type OrderFactsLite, type PlanState, type ReassignRequest } from "../../lib/shipping-accounts/plan"
import { SHIPPING_ACCOUNT_MODULE } from "../../modules/shipping-account"
import { withStaffSystemEffect } from "../../modules/staff/authorization"
import type ShippingAccountModuleService from "../../modules/shipping-account/service"

// Shipping account writes. The assignment and reassignment ROWS are the source of truth; the module links (order ->
// account, customer -> accounts) are derived from them.
//  1. A row write (assignment or reassignment) is decided AND written in one transaction under the feature-wide advisory
//     lock (module service `withFeatureLock`), and stamps `links_pending_at` on the row it writes.
//  2. `repairLinks` then runs in ONE locked transaction too: it reads the rows, makes the links match them exactly, and
//     clears the markers only after every link write succeeded. It has no compensation and nothing to undo: it is
//     idempotent, and because it always re-derives from the CURRENT rows while holding the same lock as every row write,
//     an older request can never point a link at a state that a newer request replaced. A link write that fails is
//     reported (never swallowed) and leaves the marker, so staff see "links need repair" and can run it again.
// Review shipping-accounts-4 findings 1 and 2.

type Resolver = { resolve<T = unknown>(key: string): T }
type LinkData = Record<string, Record<string, string>>
type Link = {
  create(data: LinkData | LinkData[]): Promise<unknown>
  dismiss(data: LinkData | LinkData[]): Promise<unknown>
  list(data: LinkData | LinkData[], options?: unknown): Promise<Array<Record<string, unknown>>>
}

const svc = (c: Resolver) => c.resolve<ShippingAccountModuleService>(SHIPPING_ACCOUNT_MODULE)

export const orderLink = (accountId: string, orderId: string) => ({
  [SHIPPING_ACCOUNT_MODULE]: { shipping_account_id: accountId },
  [Modules.ORDER]: { order_id: orderId },
})

export const customerLink = (customerId: string, accountId: string) => ({
  [Modules.CUSTOMER]: { customer_id: customerId },
  [SHIPPING_ACCOUNT_MODULE]: { shipping_account_id: accountId },
})

/** Writes pending changes of the locked transaction in the order they were made (still inside the transaction). */
async function flush(ctx: Context) {
  await (ctx as { transactionManager?: { flush?: () => Promise<void> } }).transactionManager?.flush?.()
}

export const refusal = (e: unknown): unknown =>
  e instanceof PlanRefusal ? new MedusaError(e.kind === "not_found" ? MedusaError.Types.NOT_FOUND : MedusaError.Types.INVALID_DATA, e.message) : e

/** Accounts, current assignment rows and reassignments, read with the locked transaction's context. */
export async function readLockedState(s: ShippingAccountModuleService, ctx: Context): Promise<PlanState> {
  const [accounts, rows, reassignments] = await Promise.all([
    s.listShippingAccounts({}, { take: null, order: { title: "ASC" } }, ctx),
    s.listShippingAssignments({ superseded_at: null }, { take: null, order: { created_at: "ASC" } }, ctx),
    s.listShippingReassignments({}, { take: null }, ctx),
  ])
  return {
    accounts: accounts as never,
    rows: rows as never,
    reassignments: reassignments.map((r) => ({ id: r.id, person_keys: (r.person_keys as unknown as string[]) ?? [], from_account_id: r.from_account_id, to_account_id: r.to_account_id, created_at: r.created_at, match_key_id: (r as { match_key_id?: string | null }).match_key_id ?? null })),
  }
}

export type WriteAssignmentInput = { facts: OrderFactsLite; request: AssignRequest }
export type WriteAssignmentOutput = { assignment: Record<string, unknown>; unchanged: boolean; is_override: boolean; order_id: string; account_id: string; customer_id: string | null }
type AssignmentComp = { created_id: string; previous_id: string | null } | null

/** Decide and write the order's assignment in ONE locked transaction (supersede + create + back-pointer). */
export const writeAssignmentStep = createStep(
  "shipping-account-write-assignment",
  async (input: WriteAssignmentInput, { container }) => {
    const s = svc(container)
    let out: { output: WriteAssignmentOutput; comp: AssignmentComp }
    try {
      out = await s.withFeatureLock(async (ctx) => {
        const plan = planAssignment(await readLockedState(s, ctx), input.facts, input.request)
        if (plan.kind === "unchanged") {
          const own = plan.own as unknown as Record<string, unknown>
          return { output: { assignment: own, unchanged: true, is_override: !!own.is_override, order_id: input.facts.id, account_id: own.account_id as string, customer_id: plan.customer_id }, comp: null }
        }
        if (plan.previous_id) {
          await s.updateShippingAssignments({ id: plan.previous_id, superseded_at: new Date() }, ctx)
          // The unit of work would flush the insert before this update and trip the one-current-row-per-order index.
          await flush(ctx)
        }
        const created = await s.createShippingAssignments({ ...plan.row, links_pending_at: new Date() } as typeof plan.row, ctx)
        if (plan.previous_id) await s.updateShippingAssignments({ id: plan.previous_id, superseded_by: created.id }, ctx)
        return {
          output: { assignment: created as unknown as Record<string, unknown>, unchanged: false, is_override: plan.is_override, order_id: input.facts.id, account_id: plan.row.account_id, customer_id: plan.customer_id },
          comp: { created_id: created.id, previous_id: plan.previous_id },
        }
      })
    } catch (e) {
      throw refusal(e)
    }
    return new StepResponse(out.output, out.comp)
  },
  async (comp: AssignmentComp | undefined, { container }) => {
    if (!comp) return
    const s = svc(container)
    await s.withFeatureLock(async (ctx) => {
      // Only undo our own row while it is still the order's current one; a later write is never overwritten.
      const [created] = await s.listShippingAssignments({ id: comp.created_id }, { take: 1 }, ctx)
      if (!created || created.superseded_at) return
      await s.deleteShippingAssignments(comp.created_id, ctx)
      await flush(ctx)
      if (comp.previous_id) await s.updateShippingAssignments({ id: comp.previous_id, superseded_at: null, superseded_by: null }, ctx)
    })
  }
)

export type WriteReassignmentInput = { request: ReassignRequest; key_id: string | null }

/** Decide and write an explicit move in ONE locked transaction. */
export const writeReassignmentStep = createStep(
  "shipping-account-write-reassignment",
  async (input: WriteReassignmentInput, { container }) => {
    const s = svc(container)
    let created: { id: string; customer_ids: string[]; to_account_id: string; from_account_id: string | null }
    try {
      created = await s.withFeatureLock(async (ctx) => {
        const plan = planReassignment(await readLockedState(s, ctx), input.key_id, input.request)
        // JSON columns are typed as records by the model DSL; the stored value is a string list.
        const row = await s.createShippingReassignments({ ...plan, person_keys: plan.person_keys as unknown as Record<string, unknown>, customer_ids: plan.customer_ids as unknown as Record<string, unknown>, links_pending_at: new Date() }, ctx)
        return { id: row.id, customer_ids: plan.customer_ids, to_account_id: plan.to_account_id, from_account_id: plan.from_account_id }
      })
    } catch (e) {
      throw refusal(e)
    }
    return new StepResponse(created, created.id)
  },
  async (id: string | undefined, { container }) => {
    if (!id) return
    const s = svc(container)
    await s.withFeatureLock(async (ctx) => {
      await s.deleteShippingReassignments(id, ctx)
    })
  }
)

export type LinkScope = { order_ids?: string[]; reassignment_ids?: string[] }
export type LinkRepairOutput = { orders: number; customers: number; created: number; dismissed: number; cleared: number }

/** A link write failed during repair. Carries a fixed code only (never the link error's message). */
export const LINK_REPAIR_CODE = /^Shipping account links could not be updated \(([a-z_]+)\)/
export class LinkRepairError extends MedusaError {
  constructor(readonly code: string) {
    super(MedusaError.Types.UNEXPECTED_STATE, `Shipping account links could not be updated (${code}). The assignment is saved; use Repair links to try again.`)
  }
}

/**
 * Runs one link-module call from INSIDE the locked repair transaction. In a staff request every native transaction
 * first takes the staff_owner_guard row lock and keeps it until commit (modules/staff/authorization.ts). The repair
 * transaction already took it, asserted the caller's live role and holds it until the markers are cleared and it
 * commits, so a role change cannot commit while these writes run. The link module opens its own transactions on other
 * connections: asked to take the same row lock again, each one waits on this request's own open transaction, which
 * waits on it (the 211 s stall found by the browser proof). So the link calls run as the system effect of the already
 * admitted repair, the same pattern authorization.ts uses for nested native bookkeeping under a held mutex. The guard,
 * its triggers and the admission check itself are unchanged. Only use this inside `withFeatureLock`'s callback.
 */
const linkCall = <T>(job: () => Promise<T>): Promise<T> => withStaffSystemEffect(job)

const pendingOf = <T extends { links_pending_at?: unknown }>(rows: T[]) => rows.filter((r) => r.links_pending_at)
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])

/**
 * Makes the order and customer links match the rows, in one locked transaction. Scope: the rows still marked pending
 * (all of them, or only those of the given orders / reassignments) plus the given orders. Clears those markers only
 * when every link write succeeded; on any failure it throws a `LinkRepairError` and the markers stay.
 */
export async function repairLinks(container: Resolver, scope: LinkScope | null): Promise<LinkRepairOutput> {
  const s = svc(container)
  const link = container.resolve<Link>(ContainerRegistrationKeys.LINK)
  return await s.withFeatureLock(async (ctx) => {
    // Sequential: one transaction is one connection.
    const rows = await s.listShippingAssignments({}, { take: null }, ctx)
    const reassignments = await s.listShippingReassignments({}, { take: null }, ctx)
    const pendA = pendingOf(rows).filter((r) => !scope || (scope.order_ids ?? []).includes(r.order_id))
    const pendR = pendingOf(reassignments).filter((r) => !scope || (scope.reassignment_ids ?? []).includes(r.id))
    const orderIds = [...new Set([...pendA.map((r) => r.order_id), ...(scope?.order_ids ?? [])])]
    const customerIds = new Set<string>()
    for (const r of rows) if (orderIds.includes(r.order_id) && r.customer_id) customerIds.add(r.customer_id)
    for (const r of pendR) for (const c of asList(r.customer_ids)) customerIds.add(c)

    // What the rows say: the order's current row; every account a customer's rows or explicit moves ever named.
    const wantOrder = new Map<string, string | null>(orderIds.map((id) => [id, rows.find((r) => r.order_id === id && !r.superseded_at)?.account_id ?? null]))
    const wantCustomer = new Map<string, Set<string>>([...customerIds].map((id) => [id, new Set<string>()]))
    for (const r of rows) if (r.customer_id && wantCustomer.has(r.customer_id)) wantCustomer.get(r.customer_id)!.add(r.account_id)
    for (const r of reassignments) for (const c of asList(r.customer_ids)) wantCustomer.get(c)?.add(r.to_account_id)

    const out: LinkRepairOutput = { orders: orderIds.length, customers: customerIds.size, created: 0, dismissed: 0, cleared: 0 }
    const run = async (code: string, job: () => Promise<unknown>) => {
      try {
        await linkCall(job)
      } catch {
        throw new LinkRepairError(code)
      }
    }
    // The link API needs both keys of every pair, so the existing links are listed against every known account id.
    const accountIds = [...new Set([...(await s.listShippingAccounts({}, { take: null }, ctx)).map((a) => a.id), ...rows.map((r) => r.account_id), ...reassignments.map((r) => r.to_account_id)])]
    const pairs = <T>(ids: string[], make: (id: string, account: string) => T) => ids.flatMap((id) => accountIds.map((a) => make(id, a)))
    const haveOrder = orderIds.length && accountIds.length ? await linkCall(() => link.list(pairs(orderIds, (id, a) => orderLink(a, id)))) : []
    for (const id of orderIds) {
      const want = wantOrder.get(id) ?? null
      const have = haveOrder.filter((l) => l.order_id === id).map((l) => l.shipping_account_id as string)
      // An order holds ONE link (the link table is unique per order), so the old one goes first. If the create then
      // fails the order has no link for a moment, but the marker stays and the next repair puts the right one in.
      for (const old of have.filter((a) => a !== want)) await run("order_link_dismiss", () => link.dismiss(orderLink(old, id))).then(() => out.dismissed++)
      if (want && !have.includes(want)) await run("order_link_create", () => link.create(orderLink(want, id))).then(() => out.created++)
    }
    const haveCustomer = customerIds.size && accountIds.length ? await linkCall(() => link.list(pairs([...customerIds], (id, a) => customerLink(id, a)))) : []
    for (const [id, want] of wantCustomer) {
      const have = new Set(haveCustomer.filter((l) => l.customer_id === id).map((l) => l.shipping_account_id as string))
      for (const a of want) if (!have.has(a)) await run("customer_link_create", () => link.create(customerLink(id, a))).then(() => out.created++)
      for (const a of have) if (!want.has(a)) await run("customer_link_dismiss", () => link.dismiss(customerLink(id, a))).then(() => out.dismissed++)
    }
    // Every link matches the rows: clear the markers in the same locked transaction.
    if (pendA.length) await s.updateShippingAssignments(pendA.map((r) => ({ id: r.id, links_pending_at: null })), ctx)
    if (pendR.length) await s.updateShippingReassignments(pendR.map((r) => ({ id: r.id, links_pending_at: null })), ctx)
    out.cleared = pendA.length + pendR.length
    return out
  })
}

/** Re-derives the links from the rows (see `repairLinks`). No compensation: it is idempotent and only ever converges. */
export const repairLinksStep = createStep("shipping-account-repair-links", async (input: { scope: LinkScope | null }, { container }) => {
  return new StepResponse(await repairLinks(container, input.scope))
})
