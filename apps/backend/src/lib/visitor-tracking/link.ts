import type { Db } from "../search/db"
import { queryRows } from "../search/db"
import { newId } from "./ingest"
import { VISITOR_KEY } from "./validate"
import { assertIngestionAllowed } from "../data-requests/erasure-state"
import { withDataWriteLock } from "../data-requests/writer-guard"
import type { Scope } from "../data-requests/engine"

// Linking a visitor to a customer.
//
// The customer id comes ONLY from the authenticated request (the customer's
// token, resolved by Medusa's `authenticate`), passed in as `auth`. A
// `customer_id` in the request body is never read. A visitor that is already
// linked is never re-linked, so someone who learns another visitor's id cannot
// attach their own account to it. Staff (admin user) tokens link nothing.

export const SIGNUP_WINDOW_MS = 15 * 60_000

export type AuthContext = { actor_id?: string | null; actor_type?: string | null } | null | undefined

export type LinkStore = {
  /** Creates a minimal visitor row when none exists. */
  ensureVisitor(visitorId: string, now: Date): Promise<void>
  /** The customer the visitor is linked to, or null. */
  customerOf(visitorId: string): Promise<string | null>
  /** Sets the customer only if none is set. True when this call set it. */
  setCustomerIfUnset(visitorId: string, customerId: string, now: Date): Promise<boolean>
  /** True when some visitor is already linked to this customer. */
  customerHasVisitor(customerId: string): Promise<boolean>
  customerCreatedAt(customerId: string): Promise<Date | null>
  insertEvent(row: { visitor_id: string; type: "login" | "signup"; occurred_at: Date }): Promise<void>
}

export type LinkResult =
  | { status: "linked"; kind: "login" | "signup" }
  | { status: "already_linked" }
  | { status: "conflict" }
  | { status: "unauthenticated" }
  | { status: "invalid_visitor" }

/** signup when the account is brand new and nothing was linked to it yet, else login. */
export function decideLinkKind(input: { customerCreatedAt: Date | null; alreadyHasVisitor: boolean; now: Date }): "login" | "signup" {
  const { customerCreatedAt, alreadyHasVisitor, now } = input
  if (!alreadyHasVisitor && customerCreatedAt && now.getTime() - customerCreatedAt.getTime() <= SIGNUP_WINDOW_MS) {
    return "signup"
  }
  return "login"
}

export async function linkVisitorToCustomer(
  store: LinkStore,
  input: { auth: AuthContext; body: unknown; now: Date }
): Promise<LinkResult> {
  const { auth, body, now } = input
  // Only a signed-in CUSTOMER; the id is taken from the token, never from the body.
  const customerId = auth?.actor_type === "customer" && auth.actor_id ? auth.actor_id : null
  if (!customerId) {
    return { status: "unauthenticated" }
  }
  const raw = body && typeof body === "object" ? (body as { visitor_id?: unknown }).visitor_id : undefined
  const key = typeof raw === "string" ? raw.replace(/^vis_/, "") : ""
  if (!VISITOR_KEY.test(key)) {
    return { status: "invalid_visitor" }
  }
  const visitorId = `vis_${key}`

  await store.ensureVisitor(visitorId, now)
  const current = await store.customerOf(visitorId)
  if (current) {
    return current === customerId ? { status: "already_linked" } : { status: "conflict" }
  }
  const [alreadyHasVisitor, createdAt] = await Promise.all([
    store.customerHasVisitor(customerId),
    store.customerCreatedAt(customerId),
  ])
  const changed = await store.setCustomerIfUnset(visitorId, customerId, now)
  if (!changed) {
    // Lost a race with another link: whoever got there first owns it.
    const winner = await store.customerOf(visitorId)
    return winner === customerId ? { status: "already_linked" } : { status: "conflict" }
  }
  const kind = decideLinkKind({ customerCreatedAt: createdAt, alreadyHasVisitor, now })
  await store.insertEvent({ visitor_id: visitorId, type: kind, occurred_at: now })
  return { status: "linked", kind }
}

/** SQL-backed store. `customer` is read from the customer table (id, created_at only). */
export function sqlLinkStore(db: Db, scope: Scope): LinkStore {
  // SQL bypasses generated module methods. Each mutation must recheck canonical ids immediately
  // under the same shared lock as erasure, including callers outside the HTTP middleware.
  const write = <T>(row: Record<string, unknown>, job: () => Promise<T>) => withDataWriteLock(scope, async () => {
    await assertIngestionAllowed(scope, row)
    return job()
  })
  return {
    async ensureVisitor(visitorId, now) {
      await write({ visitor_id: visitorId }, () => db.raw(
        `insert into visitor (id, first_seen_at, last_seen_at, session_count, created_at, updated_at)
         values (?, ?, ?, 0, now(), now())
         on conflict (id) do update set deleted_at = null`,
        [visitorId, now, now]
      ))
    },
    async customerOf(visitorId) {
      const rows = await queryRows(db, `select customer_id from visitor where id = ? and deleted_at is null`, [visitorId])
      return (rows[0]?.customer_id as string | null | undefined) ?? null
    },
    async setCustomerIfUnset(visitorId, customerId, now) {
      const rows = await write({ visitor_id: visitorId, customer_id: customerId }, () => queryRows(
        db,
        `update visitor set customer_id = ?, linked_at = ?, updated_at = now()
         where id = ? and customer_id is null and deleted_at is null returning id`,
        [customerId, now, visitorId]
      ))
      return rows.length > 0
    },
    async customerHasVisitor(customerId) {
      const rows = await queryRows(db, `select 1 as one from visitor where customer_id = ? and deleted_at is null limit 1`, [customerId])
      return rows.length > 0
    },
    async customerCreatedAt(customerId) {
      const rows = await queryRows(db, `select created_at from customer where id = ? and deleted_at is null`, [customerId])
      const at = rows[0]?.created_at
      return at ? new Date(at as string | Date) : null
    },
    async insertEvent(row) {
      await write(row, () => db.raw(
        `insert into visitor_event (id, visitor_id, type, occurred_at, landing, created_at, updated_at)
         values (?, ?, ?, ?, false, now(), now())`,
        [newId("vev"), row.visitor_id, row.type, row.occurred_at]
      ))
    },
  }
}
