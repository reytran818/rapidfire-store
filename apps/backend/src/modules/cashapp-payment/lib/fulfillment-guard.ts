import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { pgArray } from "../../../lib/inventory/settle"
import { isLegacyOrder } from "../../../lib/email/order-view"
import { CRYPTO_PAYMENT_PROVIDER_ID } from "../../../lib/payment-providers"
import { isCashAppProviderId } from "./session"

// Medusa 2.21.2's createOrderFulfillmentWorkflow has no validate hook (only
// fulfillmentCreated, which runs after the fulfillment and the stock moves), so
// "no fulfillment before the money is captured" is enforced in front of the admin
// route instead, and in every other fulfillment path (delivery dispatch, order
// tools). Registered in src/api/middlewares.ts on POST /admin/orders/:id/fulfillments.
//
// Every provider needs a capture first: Cash App (staff Mark paid), crypto (captured
// automatically once the transfer is verified) and cards (the provider's capture).
// Imported orders are history and are never fulfilled here.
//
// The rule is the same everywhere a person or a screen asks "is this order paid":
// orderPaymentBlock() below. An order is paid when its original order total (from the latest `order_summary`, net of
// promotions and credit lines, not of returns) is zero or at least one
// of its payments is captured and not canceled, and none of its other live payments
// is still waiting for a capture. An order with no payment, or whose only payment
// was canceled, is NOT paid. The packing list uses the same function (lib/packing/load.ts).
//
// Every route that creates a fulfillment or a shipment is guarded: the order routes
// by requirePaidBeforeFulfillment, the core routes that carry only a fulfillment id by
// requirePaidBeforeShipment, the detached create route and the workflow-engine run route
// by the two deny guards. __tests__/fulfillment-routes.unit.spec.ts lists them from the
// installed Medusa routes and fails when a new one appears unguarded.

export const UNPAID_FULFILLMENT_MESSAGE =
  "This order is paid by Cash App and the payment has not been confirmed. Mark it paid on the Cash App payments page before fulfilling it."

export const CRYPTO_UNCAPTURED_FULFILLMENT_MESSAGE =
  "This order is paid in crypto and its payment has not been captured yet. A verified transfer is captured automatically, so wait until the payment shows as captured on the order, then fulfill it."

export const UNCAPTURED_FULFILLMENT_MESSAGE =
  "This order's payment has not been captured yet. Capture the payment on the order page before fulfilling it."

export const NO_PAYMENT_FULFILLMENT_MESSAGE =
  "This order has no captured payment (it has none, or the only payment was canceled). Take or capture a payment on the order before fulfilling it."

export const DETACHED_FULFILLMENT_MESSAGE =
  "Fulfillments are created from the order page, so that the payment can be checked first. Open the order and use Fulfill items."

export const DETACHED_SHIPMENT_MESSAGE =
  "This fulfillment is not attached to an order, so its payment cannot be checked. Ship it from the order page."

export const WORKFLOW_RUN_MESSAGE =
  "Fulfillment and shipment workflows cannot be started from the workflow API. Use the order page, which checks the payment first."

export const IMPORTED_ORDER_FULFILLMENT_MESSAGE =
  "This order was imported from the previous store. It is order history and cannot be fulfilled here."

/**
 * The ONE total the "is this order paid" rule reads: the ORIGINAL order total from the latest
 * order summary (current_order_total has returned items and edits taken off, so after a full
 * return it can be 0 while the customer still owes the original amount). The guard and the
 * packing list both select this expression, so they can never disagree on a free order.
 */
export const PAID_CHECK_TOTAL_SQL = `(select coalesce((os.totals ->> 'original_order_total')::numeric, (os.totals ->> 'current_order_total')::numeric)
                 from order_summary os where os.order_id = ? and os.deleted_at is null
                order by os.version desc limit 1)`

type RawDb = { raw: (sql: string, bindings?: readonly unknown[]) => Promise<unknown> }

/** The shared total for one order, or null when it cannot be read (null never counts as free). */
export async function loadPaidCheckTotal(container: MedusaContainer, orderId: string): Promise<unknown> {
  try {
    const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as RawDb
    const result = (await db.raw(`select ${PAID_CHECK_TOTAL_SQL} as total`, [orderId])) as
      | { rows?: Array<{ total?: unknown }> }
      | Array<{ total?: unknown }>
    const rows = Array.isArray(result) ? result : (result.rows ?? [])
    return rows[0]?.total ?? null
  } catch (error) {
    logPaidCheckFailure(container, error)
    return null
  }
}

function logPaidCheckFailure(container: MedusaContainer, error: unknown): void {
  try {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { error?: (message: string) => void } | undefined
    logger?.error?.(`[paid-check] order total read failed: ${error instanceof Error ? error.message : "unknown error"}`)
  } catch {
    // logging must never change the answer
  }
}

/** Same total as loadPaidCheckTotal for many orders in ONE query. An order that is missing or unreadable maps to null (never free). */
export async function loadPaidCheckTotals(container: MedusaContainer, orderIds: string[]): Promise<Map<string, unknown>> {
  const totals = new Map<string, unknown>(orderIds.map((id) => [id, null]))
  if (!orderIds.length) {
    return totals
  }
  try {
    const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as RawDb
    const result = (await db.raw(
      `select distinct on (os.order_id) os.order_id as order_id,
              coalesce((os.totals ->> 'original_order_total')::numeric, (os.totals ->> 'current_order_total')::numeric) as total
         from order_summary os where os.order_id = any(?::text[]) and os.deleted_at is null
        order by os.order_id, os.version desc`,
      [pgArray(orderIds)]
    )) as { rows?: Array<{ order_id: string; total?: unknown }> } | Array<{ order_id: string; total?: unknown }>
    const rows = Array.isArray(result) ? result : (result.rows ?? [])
    for (const row of rows) {
      totals.set(row.order_id, row.total ?? null)
    }
  } catch (error) {
    // unreadable: every total stays null (never free), but a broken read must be visible
    logPaidCheckFailure(container, error)
  }
  return totals
}

export type GuardedPayment = {
  provider_id: string
  amount?: unknown
  raw_amount?: unknown
  captured_at?: unknown
  canceled_at?: unknown
}

export type GuardedOrder = {
  status?: string | null
  /** The original order total from the latest order_summary (net of promotions and credit lines, not of returns). Unknown or missing counts as not zero. */
  total?: unknown
  custom_display_id?: unknown
  metadata?: Record<string, unknown> | null
  payment_collections?: Array<{ payments?: GuardedPayment[] | null } | null> | null
}

function numeric(raw: unknown): number {
  const value = raw && typeof raw === "object" && "value" in raw ? (raw as { value: unknown }).value : raw
  return Number(value)
}

function isPositive(payment: GuardedPayment): boolean {
  return numeric(payment.raw_amount ?? payment.amount) > 0
}

/** True only when the total is known and is zero (a free order needs no payment). */
function isFree(total: unknown): boolean {
  if (total === null || total === undefined || total === "") {
    return false
  }
  const value = numeric(total)
  return Number.isFinite(value) && value === 0
}

/**
 * The shared "is this order paid" rule. Null when paid; otherwise the plain reason.
 * Pure. Imported-order history is handled separately by fulfillmentBlock.
 */
export function orderPaymentBlock(order: Pick<GuardedOrder, "total" | "payment_collections">): string | null {
  const payments = (order.payment_collections ?? []).flatMap((c) => c?.payments ?? [])
  const live = payments.filter((p) => !p.canceled_at)
  // A live payment that still waits for its capture blocks, whatever else is captured.
  for (const payment of live) {
    if (payment.captured_at || !isPositive(payment)) {
      continue
    }
    if (isCashAppProviderId(payment.provider_id)) {
      return UNPAID_FULFILLMENT_MESSAGE
    }
    if (payment.provider_id === CRYPTO_PAYMENT_PROVIDER_ID) {
      return CRYPTO_UNCAPTURED_FULFILLMENT_MESSAGE
    }
    return UNCAPTURED_FULFILLMENT_MESSAGE
  }
  if (live.some((p) => p.captured_at && isPositive(p))) {
    return null
  }
  return isFree(order.total) ? null : NO_PAYMENT_FULFILLMENT_MESSAGE
}

/** Paid by the shared rule. */
export function isOrderPaid(order: Pick<GuardedOrder, "total" | "payment_collections">): boolean {
  return orderPaymentBlock(order) === null
}

/** The refusal for an order as it stands, or null when fulfillment may go ahead. Pure. */
export function fulfillmentBlock(order: GuardedOrder): string | null {
  if (isLegacyOrder(order as Parameters<typeof isLegacyOrder>[0])) {
    return IMPORTED_ORDER_FULFILLMENT_MESSAGE
  }
  return orderPaymentBlock(order)
}

async function loadOrder(container: MedusaContainer, orderId: string): Promise<GuardedOrder | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (args: Record<string, unknown>) => Promise<{ data: GuardedOrder[] }>
  }
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "status",
      "custom_display_id",
      "metadata",
      "payment_collections.id",
      "payment_collections.payments.id",
      "payment_collections.payments.provider_id",
      "payment_collections.payments.amount",
      "payment_collections.payments.raw_amount",
      "payment_collections.payments.captured_at",
      "payment_collections.payments.canceled_at",
    ],
    filters: { id: orderId },
  })
  const order = data[0]
  if (!order) {
    return null
  }
  // Same total the packing list uses; replaces the graph's computed (current) total.
  return { ...order, total: await loadPaidCheckTotal(container, orderId) }
}

/** Throws (NOT_ALLOWED, with the plain reason) when the order may not be fulfilled yet. Other orders pass. */
export async function assertPaidForFulfillment(container: MedusaContainer, orderId: string): Promise<void> {
  const order = await loadOrder(container, orderId)
  if (!order) {
    return
  }
  const message = fulfillmentBlock(order)
  if (message) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message)
  }
}

export async function requirePaidBeforeFulfillment(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    await assertPaidForFulfillment(req.scope, req.params.id)
    next()
  } catch (error) {
    next(error)
  }
}

/** Workflow ids that create, update, ship or deliver a fulfillment; the engine route must not start them. */
export const FULFILLMENT_WORKFLOW_IDS = [
  "create-order-fulfillment",
  "create-order-shipment",
  "create-fulfillment-workflow",
  "create-shipment-workflow",
  "update-fulfillment-workflow",
  "mark-order-fulfillment-as-delivered-workflow",
  "mark-fulfillment-as-delivered-workflow",
] as const

/** Throws unless every order a fulfillment belongs to is paid. A fulfillment with no order is refused. */
export async function assertPaidForFulfillmentId(container: MedusaContainer, fulfillmentId: string): Promise<void> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (args: Record<string, unknown>) => Promise<{ data: Array<{ order_id?: string | null }> }>
  }
  const { data } = await query.graph({
    entity: "order_fulfillment",
    fields: ["order_id", "fulfillment_id"],
    filters: { fulfillment_id: fulfillmentId },
  })
  const orderIds = [...new Set(data.map((row) => row.order_id).filter((id): id is string => !!id))]
  if (orderIds.length === 0) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, DETACHED_SHIPMENT_MESSAGE)
  }
  for (const orderId of orderIds) {
    const order = await loadOrder(container, orderId)
    if (!order) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, DETACHED_SHIPMENT_MESSAGE)
    }
    const message = fulfillmentBlock(order)
    if (message) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message)
    }
  }
}

/** POST /admin/fulfillments/:id/shipment: the id is a fulfillment id, so find its order first. */
export async function requirePaidBeforeShipment(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    await assertPaidForFulfillmentId(req.scope, req.params.id)
    next()
  } catch (error) {
    next(error)
  }
}

/** POST /admin/fulfillments: creates a fulfillment with no order to check, so it is refused. */
export async function denyDetachedFulfillment(_req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
  next(new MedusaError(MedusaError.Types.NOT_ALLOWED, DETACHED_FULFILLMENT_MESSAGE))
}

/** POST /admin/workflows-executions/:workflow_id/run: refuses the fulfillment and shipment workflows. */
export async function denyFulfillmentWorkflowRun(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
  const id = String(req.params.workflow_id ?? "")
  if ((FULFILLMENT_WORKFLOW_IDS as readonly string[]).includes(id)) {
    next(new MedusaError(MedusaError.Types.NOT_ALLOWED, WORKFLOW_RUN_MESSAGE))
    return
  }
  next()
}
