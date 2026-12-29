// Staff roles and the permission matrix. Pure data and pure functions: the route gate (gate.ts), the admin pages
// and the unit tests all read this one file. The owner confirms the matrix (docs/owner-decisions.md).
//
// Rules:
//  - A user with NO role assignment is read-only. STAFF_UNASSIGNED_ACCESS=full is an explicit unsafe opt-out.
//  - Unknown roles in the database have no permissions.
//  - Integration and content are route allow-lists in the gate (integration.ts): they hold no write permission.
//  - A permission that nobody lists is held by nobody; a route with no entry in route-policy.ts falls back to
//    `admin.write` (owner and manager) for writes, so a new route added by another lane is not open to everyone.

export const ROLES = ["owner", "manager", "fulfilment", "support", "accountant", "integration", "desk", "catalog", "marketing", "content", "growth"] as const
export type StaffRole = (typeof ROLES)[number]

export const ROLE_LABELS: Record<StaffRole, string> = {
  growth: "Growth (consented email only)",
  integration: "Integration (catalogue and totals)",
  content: "Content writer (read-only catalogue facts)",
  owner: "Owner / admin",
  manager: "Manager",
  fulfilment: "Fulfilment staff",
  support: "Support",
  accountant: "Read-only / accountant",
  desk: "Order desk (read-only)",
  catalog: "Catalog and stock",
  marketing: "Lifecycle and deals, proposals only",
}

export const ROLE_DESCRIPTIONS: Record<StaffRole, string> = {
  growth: "Reads lifecycle aggregates, deals and rewards settings; previews and sends screened campaigns to confirmed subscribers while campaigns are enabled. No customer exports, money changes, retries or settings changes.",
  integration: "Only the reporting catalogue and totals GET contract. No customer, order, payment, export or write access.",
  content: "For post writers and agents. Reads product facts, dates for what is new, sellable stock per size, image alt text, the lab-data honesty signals the feed carries, catalogue health and low stock, and runs the post copy check. No orders, customers, payments, exports or uploads, and no writes.",
  owner: "Everything, including staff roles, store settings and the activity log export.",
  manager: "Runs the store day to day: payments, prices, rewards, affiliate payouts, buying. Invites staff and gives roles below manager. Cannot create or change an owner or manager, delete staff or change store settings.",
  fulfilment: "Packs and ships orders, adds tracking and order notes. No payment, price or stock-count changes.",
  support: "Looks up orders and customers, writes notes and flags, edits customer details. No payments, shipping or prices.",
  accountant: "Read-only: orders, payments, reports, affiliates and the activity log. Changes nothing.",
  desk: "For the order-desk agent. Reads orders, customers, stock levels, product lab data, tracking, the email log, delivery status, buy-again and claim status; writes order and customer notes and flags. Cannot read payment, Cash App or crypto routes (order detail pages still show their payment fields). No customer or group edits, no fulfilment, no money.",
  catalog: "For the catalog and stock agent. Edits products, lab data, listings and stock levels; reads buying and low stock. No prices, no payments, no customers.",
  marketing: "For the lifecycle and deals agent. Reads email settings, abandoned-cart stats, deals and rewards settings, and the catalogue. Proposals only: no customer exports, no deal or rewards changes, no sending.",
}

export type PermissionDef = { key: string; label: string; group: string }

export const PERMISSIONS = [
  { key: "email.send", label: "Preview, test and send consented email campaigns", group: "Customers" },
  { key: "orders.fulfil", label: "Fulfil and ship orders, add tracking, bulk status changes", group: "Orders" },
  { key: "orders.notes", label: "Write internal notes and flags on orders and customers", group: "Orders" },
  { key: "orders.edit", label: "Edit orders (order edits, returns, claims, exchanges, draft orders, addresses)", group: "Orders" },
  { key: "orders.cancel", label: "Cancel orders", group: "Orders" },
  { key: "payments.mark_paid", label: "Mark a Cash App order paid", group: "Money" },
  { key: "payments.cancel_unpaid", label: "Cancel unpaid Cash App orders, run auto-cancel", group: "Money" },
  { key: "payments.capture", label: "Capture a payment from the core order page", group: "Money" },
  { key: "payments.refund", label: "Refund a payment", group: "Money" },
  { key: "prices.edit", label: "Change prices, price lists, promotions and campaigns", group: "Money" },
  { key: "rewards.adjust", label: "Adjust a customer's rewards balance", group: "Money" },
  { key: "rewards.settings", label: "Change rewards rules and settings", group: "Money" },
  { key: "deals.edit", label: "Change deals and payment-method pricing", group: "Money" },
  { key: "affiliates.view", label: "See affiliates, referrals and payouts", group: "Affiliates" },
  { key: "affiliates.manage", label: "Approve affiliates, edit codes, withhold commissions", group: "Affiliates" },
  { key: "affiliates.payout", label: "Record an affiliate payout", group: "Affiliates" },
  { key: "reviews.moderate", label: "Read, approve, edit or reject product reviews and manage home page testimonials", group: "Customers" },
  { key: "catalog.edit", label: "Edit products, collections, categories and uploads", group: "Catalogue" },
  { key: "catalog.publish", label: "Publish a product (set its status to published)", group: "Catalogue" },
  { key: "lab.edit", label: "Edit lab data and certificates", group: "Catalogue" },
  { key: "listing.use", label: "Use the listing assistant", group: "Catalogue" },
  { key: "inventory.edit", label: "Change stock levels and reservations", group: "Stock" },
  { key: "buying.view", label: "See buying and forecasting", group: "Stock" },
  { key: "buying.edit", label: "Change forecast settings, run forecasts and briefs", group: "Stock" },
  { key: "reports.view", label: "See reports and exports", group: "Reports" },
  { key: "costs.view", label: "See what stock cost, supplier names, profit and margin", group: "Costs" },
  { key: "costs.edit", label: "Edit packaging materials, size costs, delivery costs and running costs", group: "Costs" },
  { key: "costs.pay_view", label: "See what each virtual assistant or staff member is paid", group: "Costs" },
  { key: "customers.export", label: "Download customer and order exports (names, emails, phone numbers, cities)", group: "Reports" },
  { key: "visitors.view", label: "See visitor statistics", group: "Reports" },
  { key: "customers.edit", label: "Edit customers and customer groups", group: "Customers" },
  { key: "audit.view", label: "See the activity log", group: "Staff" },
  { key: "audit.export", label: "Export the activity log (CSV)", group: "Staff" },
  { key: "staff.manage", label: "Assign any staff role, including owner and manager", group: "Staff" },
  { key: "staff.invite", label: "Invite staff and give roles below manager", group: "Staff" },
  { key: "settings.edit", label: "Change store settings, regions, stock locations, shipping, tax, users, API keys", group: "Staff" },
  { key: "payments.view", label: "Read payment detail: payments, Cash App and crypto payment routes", group: "Money" },
  { key: "payments.plugin_status_view", label: "Read the card plugin's status and version pages (no settings or order actions; signed-in people only, never an API key)", group: "Money" },
  { key: "customers.view", label: "Read customers, customer groups, orders, draft orders, returns, claims, notes, tracking and the email log", group: "Customers" },
  { key: "deliveries.view", label: "Read delivery windows and delivery status", group: "Orders" },
  { key: "catalog.view", label: "Read products, product lab data, lab vocabulary and templates, and low stock", group: "Catalogue" },
  { key: "lab.read", label: "Read lab imports and certificate readings, staff attribution, costs and files", group: "Catalogue" },
  { key: "listing.read", label: "Read listing drafts, staff attribution, costs and source photos", group: "Catalogue" },
  { key: "uploads.read", label: "Read uploaded files and their URLs", group: "Catalogue" },
  { key: "marketing.view", label: "Read deals, rewards settings and totals", group: "Reports" },
  { key: "marketing.stats", label: "Read abandoned-cart stats and email settings", group: "Reports" },
  { key: "inventory.history", label: "Read stock history, staff attribution and removal notes", group: "Stock" },
  { key: "inventory.view", label: "Read stock levels, reservations and stock locations", group: "Stock" },
  { key: "admin.ui", label: "Admin screen basics: own permissions and saved screen layouts", group: "Staff" },
  { key: "admin.read", label: "Open the ordinary screens: orders, products, customers, stock, promotions, settings pages that hold no secrets", group: "Staff" },
  { key: "admin.write", label: "Anything else that changes data (default for routes not listed)", group: "Staff" },
] as const satisfies readonly PermissionDef[]

export type Permission = (typeof PERMISSIONS)[number]["key"]
export const PERMISSION_KEYS: readonly Permission[] = PERMISSIONS.map((p) => p.key)

const ALL = PERMISSION_KEYS

/** Reads that used to ride on admin.read. Every role (and unassigned account) that held admin.read before keeps them. */
const READ_VIEWS = ["payments.view", "customers.view", "marketing.view", "catalog.view", "lab.read", "listing.read", "uploads.read", "inventory.view", "inventory.history", "admin.ui"] as const satisfies readonly Permission[]

export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  growth: ["admin.ui", "marketing.view", "marketing.stats", "email.send"],
  integration: ["reports.view"],
  // Route allow-list role (integration.ts): holds no permission key, so it can never pass a permission check.
  content: [],
  owner: ALL,
  manager: ALL.filter((p) => p !== "staff.manage" && p !== "settings.edit" && p !== "audit.export" && p !== "costs.pay_view"),
  fulfilment: ["admin.read", "orders.fulfil", "orders.notes", ...READ_VIEWS, "deliveries.view"],
  support: ["admin.read", "orders.notes", "customers.edit", "reviews.moderate", ...READ_VIEWS],
  accountant: ["admin.read", "affiliates.view", "reports.view", "audit.view", "buying.view", "costs.view", "costs.pay_view", ...READ_VIEWS],
  // Agent roles (least privilege). None can ever hold staff.manage, settings.edit or a money permission.
  // They hold NO admin.read: that key opens staff users, promotions, campaigns, price lists, tax, shipping and settings pages.
  // Each gets only the view keys of its own lane.
  desk: ["admin.ui", "orders.notes", "customers.view", "deliveries.view", "catalog.view", "inventory.view"],
  catalog: ["admin.ui", "catalog.view", "catalog.edit", "lab.edit", "lab.read", "listing.use", "listing.read", "uploads.read", "inventory.view", "inventory.history", "inventory.edit", "buying.view"],
  marketing: ["admin.ui", "catalog.view", "marketing.view", "marketing.stats"],
}

/**
 * Reads an account with no role row keeps until an owner assigns one (a freshly accepted invite). Personal and payment
 * data stays closed: no customers.view (customers, orders, notes), payments.view (Cash App, crypto, payments),
 * inventory.history (staff attribution), lab.read (lab history), listing.read (listing drafts name the staff member who
 * made or applied them by email; access audit round 8) or uploads.read.
 */
export const UNASSIGNED_READS = READ_VIEWS.filter((key) => !["customers.view", "payments.view", "inventory.history", "lab.read", "listing.read", "uploads.read"].includes(key))

/** Staff roles that may never hold these, whatever the matrix says (checked by tests). */
export const AGENT_ROLES = ["desk", "catalog", "marketing"] as const satisfies readonly StaffRole[]
export const NEVER_FOR_AGENT_ROLES: readonly Permission[] = [
  "staff.manage", "staff.invite", "settings.edit", "admin.write", "admin.read", "payments.view", "payments.plugin_status_view", "payments.mark_paid", "payments.cancel_unpaid", "payments.capture", "payments.refund",
  "catalog.publish", "prices.edit", "rewards.adjust", "rewards.settings", "deals.edit", "affiliates.payout", "customers.export", "audit.export",
  "costs.view", "costs.edit", "costs.pay_view",
]

/**
 * Pseudo-role recorded by the staff module's migration for every admin account that existed before the gate shipped:
 * full access, exactly what they had. It cannot be assigned from the admin or the script; assigning a real role
 * replaces it. Accounts created after the gate (an accepted invite, `medusa user`) have no row and are read-only.
 */
export const LEGACY_ROLE = "legacy_full"
export const LEGACY_LABEL = "Existing account (full access until a role is set)"

export type UnassignedAccess = "full" | "read_only"

/**
 * What an account with NO role row may do. Default read_only (ordinary screens, no changes): an account created after the
 * gate shipped, such as a freshly accepted invite, must never start with full access. `full` is an explicit opt-out.
 */
export function unassignedAccessFrom(env: Record<string, string | undefined> = process.env): UnassignedAccess {
  return env.STAFF_UNASSIGNED_ACCESS === "full" ? "full" : "read_only"
}

/**
 * Permissions never granted by the legacy full-access pseudo-role or by STAFF_UNASSIGNED_ACCESS=full: only a role that
 * lists them in ROLE_PERMISSIONS holds them. `payments.plugin_status_view` (owner and manager, owner decision 2026-12-07).
 */
export const EXPLICIT_ROLE_ONLY: readonly Permission[] = ["payments.plugin_status_view"]

/** A role key from the database, or null for "no assignment". Unknown keys come back as "unknown". */
export type RoleInput = string | null | undefined

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value)
}

/**
 * Whether a user with this role may do `permission`.
 *  - no assignment: everything under "full"; under "read_only" (the default) `admin.read` plus the non-personal view keys
 *    in UNASSIGNED_READS (no customers, orders, payments, stock history, lab history or uploads)
 *  - the legacy pseudo-role: everything
 *  - unknown role key: nothing at all (not even reads)
 */
export function roleCan(
  role: RoleInput,
  permission: Permission,
  unassigned: UnassignedAccess = unassignedAccessFrom()
): boolean {
  // Permissions only an EXPLICITLY assigned role may hold: checked before the unassigned "full" and legacy fallbacks,
  // which otherwise grant everything (owner decision 2026-12-07: plugin status and versions are owner and manager only).
  if ((EXPLICIT_ROLE_ONLY as readonly string[]).includes(permission)) {
    return isStaffRole(role) && ROLE_PERMISSIONS[role].includes(permission)
  }
  if (!role) {
    return unassigned === "full" || permission === "admin.read" || (UNASSIGNED_READS as readonly string[]).includes(permission)
  }
  if (role === LEGACY_ROLE) {
    return true
  }
  if (!isStaffRole(role)) {
    return false
  }
  return ROLE_PERMISSIONS[role].includes(permission)
}

/**
 * Permissions only a signed-in HUMAN user may hold: never a secret API key, whatever role the key is assigned (owner
 * decision 2026-12-07: the plugin status and versions pages are for a human owner or manager, never an API key).
 */
export const HUMAN_USER_ONLY: readonly Permission[] = ["payments.plugin_status_view"]

/**
 * `roleCan` for a concrete actor: a human-user-only permission also requires `actorType === "user"`. Every other
 * permission answers exactly as `roleCan`. The staff gate and `/admin/staff/me` use this.
 */
export function actorCan(
  actorType: string | null | undefined,
  role: RoleInput,
  permission: Permission,
  unassigned: UnassignedAccess = unassignedAccessFrom()
): boolean {
  if (actorType !== "user" && (HUMAN_USER_ONLY as readonly string[]).includes(permission)) {
    return false
  }
  return roleCan(role, permission, unassigned)
}

/** The permission list for a concrete actor (an API key is never told it holds a human-user-only permission). */
export function permissionsForActor(
  actorType: string | null | undefined,
  role: RoleInput,
  unassigned: UnassignedAccess = unassignedAccessFrom()
): Permission[] {
  return PERMISSION_KEYS.filter((p) => actorCan(actorType, role, p, unassigned))
}

/** The permission list handed to the admin UI (so it can hide buttons; the server still enforces). */
export function permissionsFor(role: RoleInput, unassigned: UnassignedAccess = unassignedAccessFrom()): Permission[] {
  return PERMISSION_KEYS.filter((p) => roleCan(role, p, unassigned))
}

/**
 * Roles a manager may invite or give (owner decision 2026-12-04, managers create staff). Everything below manager that a
 * person can hold, except: `integration` is for API keys and stays owner only, and `accountant` stays owner only (owner
 * question 73, answered 2026-12-05): it carries `costs.pay_view`, what each person is paid, which managers do not see.
 */
export const MANAGER_ASSIGNABLE_ROLES: readonly StaffRole[] = ["fulfilment", "support", "desk", "catalog", "marketing", "growth", "content"]

/** Roles below manager that only an owner may give, change or invite for, with the reason shown to a manager. */
export const OWNER_ONLY_ROLE_REASONS: Partial<Record<StaffRole, string>> = {
  accountant: "Only an owner can give the Read-only / accountant role: it shows what each person is paid.",
}

/** The roles this caller may give: every role with staff.manage (owner, legacy full access), the list above with staff.invite. */
export function rolesAssignableBy(actorRole: RoleInput, unassigned: UnassignedAccess = unassignedAccessFrom()): readonly StaffRole[] {
  if (roleCan(actorRole, "staff.manage", unassigned)) return ROLES
  if (roleCan(actorRole, "staff.invite", unassigned)) return MANAGER_ASSIGNABLE_ROLES
  return []
}

const OWNER_ONLY = "Only an owner can"

/**
 * Why `actorRole` may not change `targetUserId` from `from` to `to`, or null when allowed. The staff module service runs
 * this inside the role transaction on freshly read roles (the route's 403 is only the friendly copy of it).
 *  - staff.manage (owner, legacy full access): anything; the database trigger still keeps one live owner.
 *  - staff.invite (manager): only a role below manager, only on an account that has no role or a role below manager,
 *    never their own role, never removing a role (no role reopens reads that some roles below manager lack).
 */
export function roleChangeRefusal(input: { actorId: string | null; actorRole: RoleInput; targetUserId: string; from: RoleInput; to: RoleInput }, unassigned: UnassignedAccess = unassignedAccessFrom()): string | null {
  const { actorId, actorRole, targetUserId, from, to } = input
  if ((from ?? null) === (to ?? null)) return null
  if (roleCan(actorRole, "staff.manage", unassigned)) return null
  if (!roleCan(actorRole, "staff.invite", unassigned)) return "Only an owner or manager can change staff roles."
  if (actorId && actorId === targetUserId) return "You cannot change your own role. Ask an owner."
  const below = MANAGER_ASSIGNABLE_ROLES as readonly string[]
  if (from && !below.includes(from)) {
    return from === "accountant"
      ? `${OWNER_ONLY} change the role of a Read-only / accountant account: it shows what each person is paid.`
      : `${OWNER_ONLY} change the role of an owner, manager, integration or existing full-access account.`
  }
  if (!to) return `${OWNER_ONLY} remove a staff role.`
  if (!below.includes(to)) return (isStaffRole(to) && OWNER_ONLY_ROLE_REASONS[to]) || `${OWNER_ONLY} give the ${isStaffRole(to) ? ROLE_LABELS[to] : to} role.`
  return null
}

/** Why `actorRole` may not create, resend or revoke an invite for `inviteRole` (null = an invite with no role). */
export function inviteChangeRefusal(actorRole: RoleInput, inviteRole: RoleInput, unassigned: UnassignedAccess = unassignedAccessFrom()): string | null {
  if (roleCan(actorRole, "staff.manage", unassigned)) return null
  if (!roleCan(actorRole, "staff.invite", unassigned)) return "Only an owner or manager can invite staff."
  if (inviteRole && isStaffRole(inviteRole) && OWNER_ONLY_ROLE_REASONS[inviteRole]) {
    return `${OWNER_ONLY} invite, resend or revoke an invite for the ${ROLE_LABELS[inviteRole]} role: it shows what each person is paid.`
  }
  if (!inviteRole || !(MANAGER_ASSIGNABLE_ROLES as readonly string[]).includes(inviteRole)) {
    return `${OWNER_ONLY} invite, resend or revoke an invite for ${inviteRole && isStaffRole(inviteRole) ? `the ${ROLE_LABELS[inviteRole]} role` : "an account with no role"}.`
  }
  return null
}

/** Roles whose assignment raises a user's power: assigning one of these triggers a staff alert. */
export const ESCALATION_ROLES: readonly StaffRole[] = ["owner", "manager"]

export function isEscalation(from: RoleInput, to: RoleInput): boolean {
  return !!to && isStaffRole(to) && ESCALATION_ROLES.includes(to) && from !== to
}
