// Where a signed-in staff member lands. Medusa's dashboard always opens on /orders ("/" redirects there, and so does
// sign-in). The orders list needs `customers.view`, so an account with no role yet (a freshly accepted invite) or a
// role without that read (catalog) would land on the server's 403 inside Medusa's error page. This pure rule decides,
// from GET /admin/staff/me, whether to move the person to a page they can read. It changes no permission: the server
// gate (lib/staff/gate.ts) still decides every request; this only avoids opening on a page that will be refused.

export type StaffMeLike = {
  role: string | null
  unassigned_access: "full" | "read_only"
  permissions: readonly string[]
}

export type LandingDecision = { kind: "stay" } | { kind: "redirect"; to: string }

/** The calm page for an account that has nothing to read yet (admin route src/admin/routes/staff-pending). */
export const PENDING_PATH = "/staff-pending"

/** Mirrors ALLOW_LIST_ROLES in lib/staff/integration.ts (a unit test checks they agree): their reads are a fixed route
 * list, so they have no admin page to open. */
export const ALLOW_LIST_ROLES: readonly string[] = ["integration", "content"]

const ORDERS_PERMISSION = "customers.view"

/** In order: the first page whose main read the role holds. `read` is that page's main GET (checked against the
 * route policy by a unit test). */
export const LANDING_CANDIDATES: readonly { path: string; read: string; permission: string }[] = [
  { path: "/products", read: "/products", permission: "catalog.view" },
  { path: "/dashboard", read: "/reports/dashboard", permission: "reports.view" },
  { path: "/deals-fees", read: "/deals-fees", permission: "marketing.view" },
]

const KNOWN_ROLES = ["owner", "manager", "fulfilment", "support", "accountant", "integration", "desk", "catalog", "marketing", "content", "growth", "legacy_full"]

/** "/" and the orders list are where Medusa sends everyone after sign-in. */
export function isLandingPath(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, "")
  return clean === "" || clean === "/orders"
}

/**
 * True when GET /admin/staff/me was refused with 403. The gate answers that for the `integration` allow-list role, whose
 * fixed route list (lib/staff/integration.ts INTEGRATION_READS) has no /admin/staff/me, so its role cannot be read. A
 * signed-in account the gate refuses even that lookup has no admin page to open. Any other failure (401, 5xx, network)
 * is not treated as an answer.
 */
export function staffLookupForbidden(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { status?: unknown }).status === 403
}

/** Why the pending page shows: no role yet, a role with no admin page, or null when the person has somewhere to go. */
export function pendingReason(me: StaffMeLike | undefined, lookupForbidden = false): "no_role" | "no_pages" | null {
  if (lookupForbidden) return "no_pages"
  if (!me) return null
  if (me.role === null) return me.unassigned_access === "full" ? null : "no_role"
  if (ALLOW_LIST_ROLES.includes(me.role) || !KNOWN_ROLES.includes(me.role)) return "no_pages"
  if (me.permissions.includes(ORDERS_PERMISSION)) return null
  return LANDING_CANDIDATES.some((c) => me.permissions.includes(c.permission)) ? null : "no_pages"
}

export function landingFor(me: StaffMeLike | undefined, pathname: string, lookupForbidden = false): LandingDecision {
  if (!isLandingPath(pathname)) return { kind: "stay" }
  if (lookupForbidden) return { kind: "redirect", to: PENDING_PATH }
  if (!me) return { kind: "stay" }
  if (pendingReason(me)) return { kind: "redirect", to: PENDING_PATH }
  if (me.permissions.includes(ORDERS_PERMISSION)) return { kind: "stay" }
  const candidate = LANDING_CANDIDATES.find((c) => me.permissions.includes(c.permission))
  return candidate ? { kind: "redirect", to: candidate.path } : { kind: "redirect", to: PENDING_PATH }
}

/**
 * True only when the server confirmed, with 403, that the signed-in account may not read its own GET /admin/users/me,
 * which Medusa's dashboard needs to open at all. Such an account is bounced back to the sign-in page, so that page
 * explains why instead of looking like a failed sign-in. A role's permissions alone never decide this: the owner
 * approved own-account reads for every role (staff self-read, 2026-12-04), so the note follows the server's answer.
 * Success, loading (undefined), 401, server errors and network failures (0) are not a refusal.
 */
export function dashboardRefused(ownAccountStatus: number | undefined): boolean {
  return ownAccountStatus === 403
}
