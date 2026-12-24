import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { staffService, type Scope } from "./service"
import { loyaltyService } from "../loyalty/service"

// Staff-only notes and flags (parity O12, A18, O11, T8). They live in the staff module's own tables; this repo
// never writes them to order or customer `metadata`, which the customer can read through the store API.

export const NOTE_TARGETS = ["order", "customer"] as const
export type NoteTarget = (typeof NOTE_TARGETS)[number]
export const NOTE_MAX_CHARS = 2000

export const FLAGS = ["wholesale", "tester", "rep_follow_up"] as const
export type Flag = (typeof FLAGS)[number]

export const FLAG_LABELS: Record<Flag, string> = {
  wholesale: "Wholesale customer",
  tester: "Tester / staff account (left out of stats)",
  rep_follow_up: "Needs a rep follow-up",
}

/** Which flags make sense on which kind of record. */
export const FLAGS_FOR: Record<NoteTarget, readonly Flag[]> = {
  customer: ["wholesale", "tester"],
  order: ["tester", "rep_follow_up"],
}

export function isNoteTarget(value: unknown): value is NoteTarget {
  return typeof value === "string" && (NOTE_TARGETS as readonly string[]).includes(value)
}

export function flagAllowed(target: NoteTarget, flag: string): flag is Flag {
  return (FLAGS_FOR[target] as readonly string[]).includes(flag)
}

/** Trim, normalise line breaks, cap length. Throws when nothing is left. */
export function cleanNoteBody(raw: string): string {
  const body = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim()
  if (!body) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Write something in the note first")
  }
  if (body.length > NOTE_MAX_CHARS) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `Notes are limited to ${NOTE_MAX_CHARS} characters`)
  }
  return body
}

type QueryLike = {
  graph: (args: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: Array<Record<string, any>> }>
}

/** The record a note or flag points at, or throws 404. Orders also report their status (rep follow-up needs a canceled order). */
export async function loadTarget(scope: Scope, type: NoteTarget, id: string): Promise<{ id: string; status?: string | null; display_id?: number | null }> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const { data } = await query.graph({
    entity: type,
    fields: type === "order" ? ["id", "status", "display_id"] : ["id"],
    filters: { id },
  })
  if (!data[0]) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `That ${type} does not exist`)
  }
  return data[0] as { id: string; status?: string | null; display_id?: number | null }
}

/** Read every tester flag by ID cursor so clearing earlier rows cannot skip unchanged flags. */
async function staffTesterIds(scope: Scope, targetType: NoteTarget): Promise<Set<string>> {
  const service = staffService(scope)
  const ids = new Set<string>()
  const take = 1000
  let cursor: string | undefined
  for (;;) {
    const rows = await service.listStaffFlags(
      { flag: "tester", target_type: targetType, ...(cursor ? { id: { $gt: cursor } } : {}) },
      { take, order: { id: "ASC" }, select: ["id", "target_id"] }
    )
    for (const row of rows) ids.add(row.target_id)
    if (rows.length < take) return ids
    cursor = rows[rows.length - 1].id
  }
}

/** Customer ids flagged as testers. Reports and forecasts leave their orders out (parity T8). */
export async function testerCustomerIds(scope: Scope): Promise<Set<string>> {
  return staffTesterIds(scope, "customer")
}

/** Order ids flagged as testers directly. */
export async function testerOrderIds(scope: Scope): Promise<Set<string>> {
  return staffTesterIds(scope, "order")
}

export type TesterFilter = { customerIds: Set<string>; orderIds: Set<string> }

/** Imported flags are server-owned loyalty metadata, never customer metadata. */
async function importedTesterCustomerIds(scope: Scope): Promise<Set<string>> {
  const service = loyaltyService(scope)
  const ids = new Set<string>()
  const take = 1000
  let cursor: string | undefined
  for (;;) {
    const rows = await service.listLoyaltyAccounts(
      cursor ? { id: { $gt: cursor } } : {},
      { take, order: { id: "ASC" }, select: ["id", "customer_id", "metadata"] }
    )
    for (const row of rows) {
      const internal = row.metadata?.legacy_internal as Record<string, unknown> | undefined
      // Match reports' JSON text predicate, including the legacy string form.
      if (internal?.is_tester === true || internal?.is_tester === "true") ids.add(row.customer_id)
    }
    if (rows.length < take) return ids
    cursor = rows[rows.length - 1].id
  }
}

/**
 * All sources must load completely before any aggregate can use the filter.
 * Resolution and page failures reject the build so callers can retain valid state and retry.
 */
export async function loadTesterFilter(scope: Scope): Promise<TesterFilter> {
  const [customerIds, orderIds, importedIds] = await Promise.all([
    testerCustomerIds(scope),
    testerOrderIds(scope),
    importedTesterCustomerIds(scope),
  ])
  for (const id of importedIds) customerIds.add(id)
  return { customerIds, orderIds }
}

/** True when an order belongs to a tester (flagged order, or placed by a tester customer). */
export function isTesterOrder(order: { id: string; customer_id?: string | null }, filter: TesterFilter): boolean {
  return filter.orderIds.has(order.id) || (!!order.customer_id && filter.customerIds.has(order.customer_id))
}
