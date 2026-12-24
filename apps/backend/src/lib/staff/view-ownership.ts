import type { MedusaRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { dirname, join } from "node:path"
import { withExtraStaffPermission } from "../../modules/staff/authorization"
import { roleOf } from "./role-lookup"
import { actorCan, LEGACY_ROLE, type Permission } from "./roles"
import { staffService } from "./service"

// Medusa 2.21.2's GET /admin/views/:entity/configurations/:id checks ownership on the row fetched with the CALLER's
// requested fields, so `?fields=id,configuration` (user_id omitted) returned another staff member's saved view: its
// search text and filters can name a customer. The application routes of the same paths call this first. It reads
// ownership with fixed fields, whatever the request asks for, and answers the SAME not-found for a missing view, a
// view of another entity and another person's private view (no existence oracle), for every role. Own views and
// system defaults (no user_id) pass; the core handler then runs unchanged.

type Authed = MedusaRequest & { auth_context?: { actor_id?: string; actor_type?: string } }

export const notFound = (id: string) =>
  new MedusaError(MedusaError.Types.NOT_FOUND, `View configuration with id: ${id} not found`)

export type StoredView = { id?: string; user_id?: string | null; is_system_default?: boolean | null; entity?: string }

/** Throws the uniform not-found unless the view exists for this entity and is the caller's own or a system default. */
export async function assertOwnViewConfiguration(req: MedusaRequest, id: unknown): Promise<StoredView> {
  const viewId = typeof id === "string" ? id : ""
  const actorId = (req as Authed).auth_context?.actor_id
  if (!viewId || !actorId) throw notFound(viewId)
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (input: unknown) => Promise<{ data: StoredView[] }>
  }
  const { data } = await query.graph({
    entity: "view_configuration",
    fields: ["id", "user_id", "is_system_default", "entity"],
    filters: { id: viewId },
  })
  const view = data?.[0]
  if (!view || view.id !== viewId || view.entity !== req.params?.entity) throw notFound(viewId)
  if (view.user_id && view.user_id !== actorId) throw notFound(viewId)
  return view
}

// Access audit 9, finding 1. A system default (no user_id) is the layout EVERY staff member opens, so it is shared
// configuration, not a personal view: core creates one whenever the body says `is_system_default: true` and lets any
// caller edit or delete one. The gate's `/admin/views/*` writes need only admin.ui, which role-less accounts and the
// agent roles hold, so a restricted account could have set a default order list that hides unpaid orders. Changing a
// shared default now needs admin.write: owner and manager (unchanged), legacy accounts and unassigned secret keys
// (which already have full access). Personal views and choosing a default as one's own active layout stay admin.ui.
// The same holds for the widget layout customizer (no feature flag): core `POST /admin/layouts/:zone/configuration` with
// `is_default: true` replaces the system default widget layout of a zone (it can hide the Cash App, crypto or delivery
// widgets, or the landing guard, for everyone), so that write needs admin.write too; a personal layout stays admin.ui.
// A role-less user follows the gate's STAFF_UNASSIGNED_ACCESS mode, exactly as it would for any other admin.write route.
export const SHARED_VIEW_PERMISSION: Permission = "admin.write"

export const sharedViewRefusal = () =>
  new MedusaError(MedusaError.Types.FORBIDDEN, "Only an owner or manager can change the shared default screen layouts.")

/**
 * The live role of the caller, read the way the staff gate reads it (fresh, no cache). `known` is false for actor types
 * the gate does not resolve (they are refused). A user with no role row keeps `role: null`, so `actorCan` applies the
 * same STAFF_UNASSIGNED_ACCESS mode as the gate (read_only refuses, the explicit `full` opt-out allows).
 */
async function liveRole(req: MedusaRequest): Promise<{ actorType: string | undefined; role: string | null; known: boolean }> {
  const { actor_id: actorId, actor_type: actorType } = (req as Authed).auth_context ?? {}
  if (!actorId) return { actorType, role: null, known: false }
  if (actorType === "user") return { actorType, role: await roleOf(req.scope, actorId, true), known: true }
  if (actorType === "api-key") {
    const [row] = await staffService(req.scope).listStaffApiKeyRoles({ api_key_id: actorId }, { take: 1 })
    return { actorType, role: row?.role ?? LEGACY_ROLE, known: true }
  }
  return { actorType, role: null, known: false }
}

/** True when the request body asks for a system default (create or promote). */
export function bodyAsksSystemDefault(req: MedusaRequest): boolean {
  const body = (req.validatedBody ?? req.body) as { is_system_default?: unknown } | undefined
  return body?.is_system_default === true
}

/**
 * True when a write to this stored view changes shared configuration: a system default with no owner, a system default
 * that still carries the user_id of whoever promoted it (core keeps user_id on promotion, so a demoted former owner would
 * otherwise still edit the default everyone opens), or a body that promotes the view.
 */
export function touchesSharedView(req: MedusaRequest, view: StoredView): boolean {
  return !view.user_id || view.is_system_default === true || bodyAsksSystemDefault(req)
}

/**
 * True when a layout write asks for the system default widget layout. Core passes the RAW body's `is_default` to the
 * workflow (truthy check in the step) while validation defaults it to false, so both are read.
 */
export function bodyAsksDefaultLayout(req: MedusaRequest): boolean {
  const raw = req.body as { is_default?: unknown } | undefined
  const validated = req.validatedBody as { is_default?: unknown } | undefined
  return Boolean(raw?.is_default) || Boolean(validated?.is_default)
}

/** Throws 403 unless the caller may change shared default layouts. Call only when the write touches one. */
export async function assertMayChangeSharedViews(req: MedusaRequest): Promise<void> {
  const { actorType, role, known } = await liveRole(req)
  if (!known || !actorCan(actorType, role, SHARED_VIEW_PERMISSION)) throw sharedViewRefusal()
}

/**
 * Runs a shared-default write with admin.write carried into every guarded transaction (modules/staff/authorization.ts),
 * so a demotion committed after the check above still stops the settings write.
 */
export function withSharedViewAuthorization<T>(action: () => T): T {
  return withExtraStaffPermission(SHARED_VIEW_PERMISSION, action)
}

const coreViews = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist/api/admin/views/[entity]/configurations")

/** The installed core handlers these application routes wrap. */
export const coreViewHandler = (route: "list" | "[id]" | "active", method: "GET" | "POST" | "DELETE") =>
  require(route === "list" ? join(coreViews, "route.js") : join(coreViews, route, "route.js"))[method] as (req: MedusaRequest, res: unknown) => Promise<unknown>

const coreLayouts = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist/api/admin/layouts/[zone]/configuration/route.js")

/** The installed core handlers of `/admin/layouts/:zone/configuration`, which the application route wraps. */
export const coreLayoutHandler = (method: "GET" | "POST" | "DELETE") =>
  require(coreLayouts)[method] as (req: MedusaRequest, res: unknown) => Promise<unknown>
