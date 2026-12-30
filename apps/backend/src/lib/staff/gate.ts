import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IAuthModuleService, IPaymentModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { alertLargeMoney, alertRoleChange, alertSettings, isLargeMoneyAction, LOGIN_FAILED_ACTION, maybeAlertLoginFailures } from "./alerts"
import { recordAudit, staffIpDigest, valueDigest } from "./audit"
import { guardStaffTransactions, withStaffAuthorization } from "../../modules/staff/authorization"
import { amountFromBody, amountFromPath, capChanges, describe, summarizeBody } from "./audit-summary"
import { allowListCanRequest, isAllowListRole } from "./integration"
import { staffService } from "./service"
import { restrictReadProjection } from "./read-projections"
import { withoutPersonalPriceRules } from "./price-rule-redaction"
import { forgetRole, roleOf } from "./role-lookup"
import { LEGACY_ROLE, PERMISSIONS, ROLE_LABELS, ROLE_PERMISSIONS, actorCan, isStaffRole, roleCan, type Permission } from "./roles"
import { matchRoute, requiredPermissions } from "./route-policy"
import { redactRestockCosts } from "../inventory/restock/redact-costs"
import { isCashAppProviderId } from "../../modules/cashapp-payment/lib/session"
import { isSystemPaymentProviderAllowed, SYSTEM_PAYMENT_PROVIDER_ID } from "../payment-providers"

// One middleware on every /admin route (registered in src/api/middlewares.ts). It does two jobs:
//  1. ENFORCE: look up the signed-in staff user's role and refuse (403) a route whose permission the role lacks
//     (route-policy.ts). Live unassigned users are read-only without personal or payment reads (UNASSIGNED_READS); deleted or deactivated users cannot access admin routes.
//  2. RECORD: for every write, append one row to the staff activity log when the response finishes, with a safe
//     summary (audit-summary.ts), the outcome and status, and the caller's address digest. Routes that know more
//     (before/after of a role change, a note's target) annotate the same row through `annotateAudit` instead of
//     writing a second one. Money actions at or above the threshold, and role grants, also email staff.

// The only writes left out of the activity log: read-only POSTs with no effect. The buying-list CSV POST is NOT here:
// it returns cost columns to `costs.view` callers, so it is logged (field names only, like every other write).
const SKIP_AUDIT = [
  /^\/admin\/listing-assistant\/duplicates$/,
  /^\/admin\/staff\/me$/,
  // Shipping account customer search: the body holds a typed email or phone and must not reach the activity log.
  /^\/admin\/shipping-accounts\/search\/?$/i,
  // Shop settings: the live email preview is a read-only render with fictional data (a POST so draft wording travels in the body).
  /^\/admin\/shop-settings\/email-preview\/?$/i,
]

/** True for the read-only POSTs that are never written to the activity log. */
export const skipsAudit = (path: string): boolean => SKIP_AUDIT.some((re) => re.test(path))

export type AuditAnnotation = {
  /** This role change and its alert request were recorded atomically by the database. */
  committedEntryId?: string
  action?: string
  targetType?: string
  targetId?: string
  summary?: string
  changes?: Record<string, unknown>
  amount?: number
  /** Ask the gate to email staff about this role grant. */
  roleChange?: { targetUserId: string; from: string | null; to: string | null }
}

const ANNOTATION_KEY = "staffAudit"

/** Called by a route handler to enrich the activity-log row the gate writes for this request. */
export function annotateAudit(res: MedusaResponse, annotation: AuditAnnotation): void {
  const locals = res.locals as Record<string, unknown>
  locals[ANNOTATION_KEY] = { ...((locals[ANNOTATION_KEY] as AuditAnnotation | undefined) ?? {}), ...annotation }
}

function permissionLabel(permission: Permission): string {
  return PERMISSIONS.find((p) => p.key === permission)?.label ?? permission
}

export function denialMessage(role: string | null, permission: Permission): string {
  const who = role && isStaffRole(role) ? ROLE_LABELS[role] : role ? `role "${role}"` : "your account (no role yet)"
  const ownerOnly = !ROLE_PERMISSIONS.manager.includes(permission)
  return `Not allowed for ${who}: ${permissionLabel(permission)}. Ask an owner${ownerOnly ? "" : " or manager"}.`
}

function genericTarget(path: string): { type: string | null; id: string | null } {
  const segments = path.split("/").filter(Boolean)
  for (let i = 1; i < segments.length; i++) {
    if (/^[a-z]{2,12}_[0-9A-Za-z]{8,}$/.test(segments[i])) {
      return { type: segments[i - 1].replace(/s$/, "").replace(/-/g, "_"), id: segments[i] }
    }
  }
  return { type: null, id: null }
}

// Product profiles can also arrive through core product fields or nested order relations.
// Apply the same staff-id boundary to every JSON response, independently of query projection.
function withoutLabAttribution(value: unknown, profile = false): unknown {
  if (Array.isArray(value)) return value.map((entry) => withoutLabAttribution(entry, profile))
  if (!value || typeof value !== "object" || value instanceof Date) return value
  const toJson = (value as { toJSON?: () => unknown }).toJSON
  if (typeof toJson === "function") {
    const serialized = toJson.call(value)
    if (serialized !== value) return withoutLabAttribution(serialized, profile)
  }
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !profile || key !== "updated_by")
    .map(([key, entry]) => [key, withoutLabAttribution(entry, key === "lab_meta" || key === "strain_profile")]))
}

// Reservation rows hold a staff id and free text. Inventory-item reads can expand them (reservation_items), so callers
// without inventory.history never receive those two fields, whatever the query projection.
// Every key under which Medusa 2.21 returns or expands reservation rows (response roots and relations).
const RESERVATION_KEYS = new Set(["reservation", "reservations", "reservation_item", "reservation_items"])

// Without customers.view the order link (line_item_id), the external id and free-form metadata go too: a reservation
// made by an order names its order line, and staff can type anything into metadata.
const RESERVATION_LINE_LINKS = new Set(["line_item_id", "external_id", "metadata"])

function withoutReservationAttribution(value: unknown, reservation = false, lineLinks = false): unknown {
  if (Array.isArray(value)) return value.map((entry) => withoutReservationAttribution(entry, reservation, lineLinks))
  if (!value || typeof value !== "object" || value instanceof Date) return value
  const toJson = (value as { toJSON?: () => unknown }).toJSON
  if (typeof toJson === "function") {
    const serialized = toJson.call(value)
    if (serialized !== value) return withoutReservationAttribution(serialized, reservation, lineLinks)
  }
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !reservation || (key !== "created_by" && key !== "description" && !(lineLinks && RESERVATION_LINE_LINKS.has(key))))
    .map(([key, entry]) => [key, withoutReservationAttribution(entry, RESERVATION_KEYS.has(key), lineLinks)]))
}

type AuthedRequest = MedusaRequest & { auth_context?: { actor_id?: string; actor_type?: string; auth_identity_id?: string } }

/** The store record for callers without admin.read (owner question 75): everything but the store's metadata. */
function withoutStoreMetadata(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  const strip = (store: unknown) => {
    if (!store || typeof store !== "object" || Array.isArray(store)) return store
    return Object.fromEntries(Object.entries(store as Record<string, unknown>).filter(([key]) => key !== "metadata"))
  }
  const out = { ...(body as Record<string, unknown>) }
  if ("store" in out) out.store = strip(out.store)
  if (Array.isArray(out.stores)) out.stores = out.stores.map(strip)
  return out
}

// The /admin routes that Medusa 2.21.2 itself serves without authentication (they export AUTHENTICATE = false):
// GET /admin/feature-flags (the dashboard reads it before sign-in) and POST /admin/invites/accept (core's own
// allowUnregistered authentication runs inside the route; our override in src/api/admin/invites/accept keeps it).
// Password reset and sign-in live under /auth, not /admin. Nothing else may reach a route without an actor.
const PUBLIC_ADMIN_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
  { method: "GET", path: /^\/admin\/feature-flags\/?$/i },
  { method: "HEAD", path: /^\/admin\/feature-flags\/?$/i },
  { method: "POST", path: /^\/admin\/invites\/accept\/?$/i },
]

/** True only for the /admin routes Medusa leaves public; every other /admin route needs an actor at the gate. */
export function isPublicAdminRoute(method: string, path: string): boolean {
  const m = method.toUpperCase()
  return PUBLIC_ADMIN_ROUTES.some((route) => route.method === m && route.path.test(path))
}

export async function staffGate(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  try {
    const method = req.method.toUpperCase()
    if (method === "OPTIONS") {
      return next()
    }
    const fullUrl = req.originalUrl ?? req.url
    const path = fullUrl.split("?")[0]
    const match = matchRoute(method, path)
    const actorId = (req as AuthedRequest).auth_context?.actor_id
    const actorType = (req as AuthedRequest).auth_context?.actor_type
    if (!actorId) {
      if (match.policy?.blocked) {
        return next(new MedusaError(MedusaError.Types.FORBIDDEN, match.policy.blocked))
      }
      if (method === "POST" && match.template.toLowerCase() === "/admin/invites/accept") {
        // The wildcard gate runs before core's allowUnregistered authentication.
        // Resolve the authenticated identity only when the handler ends the response.
        await watchResponse(req, res, { actorId: "", role: null, match, path, method, ip: staffIpDigest(req as never), inviteAcceptance: true })
      }
      // Medusa authenticates every /admin route before this gate, except routes that export AUTHENTICATE = false.
      // Only the routes Medusa itself leaves public may continue without an actor; any other route (for example a
      // plugin route that authenticates itself after this gate) is refused, so no role check is ever skipped.
      if (isPublicAdminRoute(method, path)) {
        return next()
      }
      return next(new MedusaError(MedusaError.Types.UNAUTHORIZED, "Sign in to use this admin route."))
    }
    const needsPermission = match.permission !== null || !!match.policy?.bodyKeyRequires
    // Unassigned secret keys retain their existing access. Assignments are read fresh on every key request.
    const role = actorType === "user" ? await roleOf(req.scope, actorId)
      : actorType === "api-key" ? (await staffService(req.scope).listStaffApiKeyRoles({ api_key_id: actorId }, { take: 1 }))[0]?.role ?? LEGACY_ROLE
        : LEGACY_ROLE

    let needed = needsPermission ? requiredPermissions(match, req.body) : []
    const selfParam = match.policy?.selfParam
    if (selfParam && match.params[selfParam] === actorId) {
      needed = needed.filter((p) => p !== match.policy?.permission)
    }
    let denied: Permission | undefined = isAllowListRole(role)
      ? (allowListCanRequest(role, method, fullUrl) ? undefined : "admin.read")
      : needed.find((p) => !actorCan(actorType, role, p))
    if (!denied && !roleCan(role, "customers.view") && !restrictReadProjection(req, path)) {
      denied = "admin.read"
    }
    const ip = staffIpDigest(req as never)

    if (match.policy?.blocked || denied) {
      const target = match.policy?.target
      await recordAudit(req.scope, {
        actorId,
        actorRole: role,
        action: "access.denied",
        outcome: "denied",
        source: "middleware",
        method,
        path: match.template,
        statusCode: 403,
        targetType: target?.type ?? genericTarget(path).type,
        targetId: (target && match.params[target.param]) || genericTarget(path).id,
        summary: match.policy?.blocked ?? `needs ${denied}`.slice(0, 200),
        ipDigest: ip,
      })
      return next(new MedusaError(MedusaError.Types.FORBIDDEN, match.policy?.blocked ?? denialMessage(role, denied!)))
    }

    if (/^\/admin\/inventory-ops\/restock(?:\/|$)/.test(match.template.toLowerCase()) && !roleCan(role, "costs.view")) {
      const json = res.json.bind(res)
      res.json = (body) => json(redactRestockCosts(body))
    }

    if (!roleCan(role, "lab.read")) {
      const json = res.json.bind(res)
      res.json = (body) => json(withoutLabAttribution(body))
    }

    if (/^\/admin\/stores(?:\/|$)/.test(match.template.toLowerCase()) && !roleCan(role, "admin.read")) {
      const json = res.json.bind(res)
      res.json = (body) => json(withoutStoreMetadata(body))
    }

    if (!roleCan(role, "inventory.history")) {
      const json = res.json.bind(res)
      const lineLinks = !roleCan(role, "customers.view")
      res.json = (body) => json(withoutReservationAttribution(body, false, lineLinks))
    }

    // Price rules can name a customer (customer_id, customer.email, customer group ids). Without customers.view only
    // the reviewed non-personal attributes survive, on raw rule rows and on transformed prices[].rules alike.
    if (!roleCan(role, "customers.view")) {
      const json = res.json.bind(res)
      res.json = (body) => json(withoutPersonalPriceRules(body))
    }

    if (match.mutating && !skipsAudit(path)) {
      await watchResponse(req, res, { actorId, role, match, path, method, ip })
    }
    if (match.policy?.action === "payments.captured") {
      const payment = await req.scope.resolve<IPaymentModuleService>(Modules.PAYMENT)
        .retrievePayment(match.params.id, { select: ["id", "provider_id"] })
      if (isCashAppProviderId(payment.provider_id)) {
        return next(new MedusaError(MedusaError.Types.NOT_ALLOWED,
          "Cash App payments must use Mark paid on the Cash App payments page or order widget."))
      }
    }
    // Collection "Mark as paid" would authorize and capture Cash App with no amount check or reserved transaction id.
    if (match.policy?.action === "payments.marked_paid") {
      const providerId = ((req.validatedBody ?? req.body) as { provider_id?: unknown } | undefined)?.provider_id
      if (isCashAppProviderId(providerId)) {
        return next(new MedusaError(MedusaError.Types.NOT_ALLOWED,
          "Cash App payments must use Mark paid on the Cash App payments page or order widget."))
      }
      // No provider_id means Medusa's pp_system_default, which always authorizes: the order would be paid with no
      // money checked. Same rule as the test provider (local box, explicit flag, never production).
      if ((providerId === undefined || providerId === null || providerId === SYSTEM_PAYMENT_PROVIDER_ID)
        && !isSystemPaymentProviderAllowed()) {
        return next(new MedusaError(MedusaError.Types.NOT_ALLOWED,
          "Mark as paid is refused: it would record the order as paid while no payment was checked. Confirm the payment through its provider (Cash App payments page, crypto verification or the card gateway)."))
      }
    }

    if ((actorType === "user" || actorType === "api-key") && match.mutating) {
      const liveRole = actorType === "user" ? await roleOf(req.scope, actorId, true)
        : (await staffService(req.scope).listStaffApiKeyRoles({ api_key_id: actorId }, { take: 1 }))[0]?.role ?? LEGACY_ROLE
      // Recheck projections with the fresh role. Probe unrestricted requests on a copy so
      // their fields stay intact, but carry customer access into transaction revalidation.
      const projection = roleCan(liveRole, "customers.view") ? {
        method, originalUrl: fullUrl, query: { ...req.query },
        queryConfig: req.queryConfig ? { ...req.queryConfig } : undefined,
      } : req
      if (!restrictReadProjection(projection, path) && !needed.includes("customers.view")) {
        needed.push("customers.view")
      }
      const expiredPermission = isAllowListRole(liveRole)
        ? (allowListCanRequest(liveRole, method, fullUrl) ? undefined : "admin.read")
        : needed.find((permission) => !actorCan(actorType, liveRole, permission))
      if (expiredPermission) {
        return next(new MedusaError(MedusaError.Types.FORBIDDEN, denialMessage(liveRole, expiredPermission)))
      }
      const email = ((req.validatedBody ?? req.body) as { email?: unknown } | undefined)?.email
      if (method === "POST" && /^\/admin\/customers\/[^/]+$/i.test(match.template) && email !== undefined) {
        const customerId = decodeURIComponent(path.split("/").filter(Boolean)[2])
        // Check only identities already linked to this customer, never another identity by email.
        const identities = await req.scope.resolve<IAuthModuleService>(Modules.AUTH).listAuthIdentities(
          { app_metadata: { customer_id: customerId } },
          { relations: ["provider_identities"], take: null }
        )
        if (identities.some((identity) => identity.provider_identities?.some((provider) =>
          provider.provider === "emailpass" && provider.entity_id !== email))) {
          return next(new MedusaError(MedusaError.Types.INVALID_DATA,
            "Cannot change this customer's email: it must match the linked login identifier. Changing login email is not supported yet."))
        }
      }
      guardStaffTransactions(req.scope)
      return withStaffAuthorization({ actorId, actorType, permissions: needed }, () => next())
    }
    return next()
  } catch (error) {
    // Fail closed and loud: if the role cannot be looked up the request is refused (500), never waved through.
    try {
      ;(req.scope.resolve(ContainerRegistrationKeys.LOGGER) as { error(m: string): void }).error(
        `[staff-gate] FAILED ${req.method} ${(req.originalUrl ?? "").split("?")[0].slice(0, 120)}: ${(error as Error).message?.slice(0, 200)}`
      )
    } catch {
      // no logger
    }
    return next(error)
  }
}

async function watchResponse(
  req: MedusaRequest,
  res: MedusaResponse,
  ctx: { actorId: string; role: string | null; match: ReturnType<typeof matchRoute>; path: string; method: string; ip: string | null; inviteAcceptance?: boolean }
) {
  const { match } = ctx
  const policy = match.policy
  const labPreview = ctx.method === "POST" && match.template.toLowerCase() === "/admin/lab-data/import/preview"
  const body = ctx.inviteAcceptance || labPreview ? undefined : req.body
  let fullPaymentAmount: number | null = null
  let responseJson: unknown
  let invitedUserId: string | null = null
  let previewId: string | null = null
  let previewCounts: Record<string, number> | null = null
  if (policy?.money || ctx.inviteAcceptance || labPreview) {
    const original = res.json.bind(res)
    res.json = ((payload: unknown) => {
      if (policy?.money) responseJson = payload
      if (ctx.inviteAcceptance) {
        const id = (payload as { user?: { id?: unknown } } | null)?.user?.id
        if (typeof id === "string") invitedUserId = id
      }
      if (labPreview) {
        const preview = payload as { import_id?: unknown; counts?: Record<string, unknown> } | null
        if (typeof preview?.import_id === "string") previewId = preview.import_id
        if (preview?.counts && typeof preview.counts === "object") {
          previewCounts = Object.fromEntries(["total", "ready", "no_change", "with_errors", "unmatched", "with_warnings"]
            .filter((key) => Number.isSafeInteger(preview.counts![key]) && Number(preview.counts![key]) >= 0)
            .map((key) => [key, preview.counts![key] as number]))
        }
      }
      return original(payload as never)
    }) as typeof res.json
  }
  // Transport close is not handler completion. Keep that state until the handler (or error handler) ends
  // the response, even on a destroyed socket, so late annotations and alerts are included in the single row.
  let settled = false
  let aborted = false
  const settle = () => {
    if (settled) {
      return
    }
    settled = true
    void (async () => {
      const inviteAuth = (req as AuthedRequest).auth_context
      if (ctx.inviteAcceptance && (inviteAuth?.actor_type !== "user" || !inviteAuth.auth_identity_id)) return
      const actorId = ctx.inviteAcceptance ? inviteAuth!.auth_identity_id! : ctx.actorId
      const annotation = ((res.locals as Record<string, unknown>)[ANNOTATION_KEY] ?? {}) as AuditAnnotation
      if (annotation.committedEntryId) return
      const status = aborted ? null : res.statusCode
      const outcome = aborted ? "aborted" : (status as number) < 400 ? "ok" : "failed"
      const target = policy?.target
      const generic = genericTarget(ctx.path)
      const summary = summarizeBody(body, ctx.path)
      let amount: number | null = annotation.amount ?? null
      if (amount === null && policy?.money) {
        amount =
          (policy.money.fullPaymentAmount ? fullPaymentAmount : amountFromBody(body, policy.money.bodyKeys)) ??
          (policy.money.responsePath ? amountFromPath(responseJson, policy.money.responsePath) : null) ??
          fullPaymentAmount
      }
      const action = annotation.action ?? (ctx.inviteAcceptance ? "staff.invite_accepted" : policy?.action) ?? `${ctx.method.toLowerCase()} ${match.template}`
      const entryId = await recordAudit(req.scope, {
        actorId,
        actorRole: ctx.role,
        action,
        outcome,
        source: "middleware",
        method: ctx.method,
        path: match.template,
        statusCode: status,
        targetType: annotation.targetType ?? (ctx.inviteAcceptance ? "user" : labPreview ? "lab_import" : target?.type ?? generic.type),
        targetId: annotation.targetId ?? (ctx.inviteAcceptance ? invitedUserId : labPreview ? previewId : (target && match.params[target.param]) || generic.id),
        summary: annotation.summary ?? (ctx.inviteAcceptance ? "staff invitation acceptance" : describe({ action, outcome, summary })),
        changes: capChanges(annotation.changes ?? (labPreview && previewCounts ? { counts: previewCounts } : summary.fields.length ? { fields: summary.fields, values: summary.values } : null)),
        amount,
        ipDigest: ctx.ip,
      })
      // A committed grant annotation is evidence of a change, regardless of the eventual HTTP status.
      if (annotation.roleChange) {
        forgetRole(annotation.roleChange.targetUserId)
        await alertRoleChange(req.scope, {
          actorId: ctx.actorId,
          targetUserId: annotation.roleChange.targetUserId,
          from: annotation.roleChange.from,
          to: annotation.roleChange.to,
          entryId,
        })
      }
      if (outcome === "failed") return
      const settings = alertSettings()
      if (policy?.money && isLargeMoneyAction(amount, settings.moneyThreshold)) {
        await alertLargeMoney(req.scope, {
          actorId: ctx.actorId,
          action,
          amount: amount as number,
          targetId: annotation.targetId ?? ((target && match.params[target.param]) || generic.id),
          entryId,
          threshold: settings.moneyThreshold,
        })
      }
    })().catch(() => undefined)
  }
  const originalEnd = res.end
  res.end = function (...args: Parameters<typeof res.end>) {
    try {
      return originalEnd.apply(this, args)
    } finally {
      // Node does not emit finish on a destroyed response, but the handler still calls end.
      queueMicrotask(settle)
    }
  } as typeof res.end
  res.once("finish", settle)
  res.once("close", () => {
    if (!res.writableFinished) {
      aborted = true
    } else {
      settle()
    }
  })
  // Install the audit listeners first: a failed lookup still reaches the error handler and leaves a failed row.
  // Read from the module rather than the response: callers can omit amount with ?fields=id.
  // This is the same default used by Medusa's capture/refund service, in major units.
  if (policy?.money?.fullPaymentAmount || (policy?.money?.paymentAmount && (body as { amount?: unknown } | undefined)?.amount == null)) {
    try {
      fullPaymentAmount = Number((await req.scope.resolve<IPaymentModuleService>(Modules.PAYMENT).retrievePayment(match.params.id, { select: ["amount"] })).amount)
    } catch (error) {
      try {
        req.scope.resolve(ContainerRegistrationKeys.LOGGER).error(
          `[staff-audit] payment amount lookup failed for ${policy?.action} payment ${match.params.id}`
        )
      } catch {
        // The failed audit still reaches the error handler when no logger is available.
      }
      throw error
    }
  }
}

async function isStaffEmail(scope: MedusaRequest["scope"], email: string): Promise<boolean> {
  const users = scope.resolve(Modules.USER) as {
    listUsers: (filter: Record<string, unknown>, config: Record<string, unknown>) => Promise<unknown[]>
  }
  const plain = email.trim()
  return (await users.listUsers({ email: [plain, plain.toLowerCase()] }, { select: ["id"], take: 1 })).length > 0
}

/** Middleware for POST /auth/<actor>/emailpass: logs failed staff sign-ins, and staff emails tried elsewhere, and alerts on repeats. */
export function staffLoginWatch(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const ip = staffIpDigest(req as never)
  const email = typeof (req.body as { email?: unknown } | undefined)?.email === "string" ? ((req.body as { email: string }).email) : null
  // From the matched route, not the raw address: /auth/us%65r/emailpass is the same sign-in.
  const staffSignIn = req.params.actor_type?.toLowerCase() === "user"
  res.once("finish", () => {
    if (res.statusCode !== 401 && res.statusCode !== 403) {
      return
    }
    void (async () => {
      // A shopper's own wrong password is nobody's business here; one tried on a staff address is.
      if (!staffSignIn && !(email && (await isStaffEmail(req.scope, email)))) {
        return
      }
      await recordAudit(req.scope, {
        action: LOGIN_FAILED_ACTION,
        outcome: "failed",
        source: "auth",
        method: "POST",
        path: staffSignIn ? "/auth/user/emailpass" : "/auth/customer/emailpass",
        statusCode: res.statusCode,
        targetType: "login",
        targetId: email ? valueDigest(email) : null,
        summary: staffSignIn ? "admin sign-in failed" : "staff email tried at the shop's sign-in",
        ipDigest: ip,
      })
      await maybeAlertLoginFailures(req.scope, ip)
    })().catch(() => undefined)
  })
  next()
}
