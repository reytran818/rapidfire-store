import { MedusaError } from "@medusajs/framework/utils"
import { staffService, type Scope } from "./service"

// A staff user's role, for the gate and for handlers that make their own permission decision.
//
// Every decision comes from ONE database read (StaffModuleService.staffAccessSnapshot: a single SQL statement, so a
// single snapshot) that returns liveness, the deactivation marker, invite acceptance state and the role together.
// Nothing is cached: a cached role combined with a fresh acceptance read is exactly the mixing of reads that let a
// request observe "acceptance completed" and "no role" from two different moments of an invite rollback and get
// unassigned access (review staff-access-owner-4). The single statement replaces the two to three queries the old
// lookup made on every request, so dropping the cache costs nothing.

/** Kept for callers from before the cache was removed; there is nothing to forget. */
export function forgetRole(_userId?: string): void {}

const unreadable = () => new MedusaError(MedusaError.Types.UNAUTHORIZED, "Staff access could not be checked. Try again.")

/**
 * The live role of a staff user, or a refusal. `fresh` is accepted for older callers; every lookup is fresh.
 * Fails closed: an account whose state cannot be read, or reads back malformed, is refused.
 */
export async function roleOf(scope: Scope, userId: string, _fresh = false): Promise<string | null> {
  const service = staffService(scope)
  if (typeof service?.staffAccessSnapshot !== "function") throw unreadable()
  const snapshot = await service.staffAccessSnapshot(userId).catch(() => {
    throw unreadable()
  })
  if (!snapshot || typeof snapshot !== "object" || typeof snapshot.live !== "boolean"
    || (snapshot.invite !== null && snapshot.invite !== "pending" && snapshot.invite !== "completed")
    || (snapshot.role !== null && typeof snapshot.role !== "string")) {
    throw unreadable()
  }
  // JWTs and sessions can outlive the account.
  if (!snapshot.live) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "That staff account no longer exists")
  }
  // Medusa 2.21 has no native user status column; this admin-controlled marker revokes access.
  if (snapshot.deactivated) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "That staff account is deactivated")
  }
  // Invite acceptance state lives in the staff module's own table (no client route can write it): a pending account
  // is refused on every route, whatever role row it has.
  if (snapshot.invite === "pending") {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "That staff account is not ready yet")
  }
  // A completed acceptance whose final cleanup failed: finish it (best effort). The decision below does not depend
  // on it: the role returned is the one read in the same snapshot as the "completed" state.
  if (snapshot.invite === "completed") {
    await service.settlePendingStaffAccount(userId).catch(() => undefined)
  }
  return snapshot.role
}
