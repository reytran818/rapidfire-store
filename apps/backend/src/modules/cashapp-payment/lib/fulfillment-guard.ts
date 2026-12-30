import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MathBN, MedusaError } from "@medusajs/framework/utils"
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

export const REFUNDED_FULFILLMENT_MESSAGE =
  "This order has been refunded in full, so nothing new can be packed for it. Only a package that already exists can still be shipped or marked delivered."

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

// SQL twins of isFullyRefunded(), for the readers that filter or load in SQL (packing). Same arithmetic: raw_amount value
// (else amount) of the capture and refund ROWS, summed per payment, unrounded. `p` is the payment alias.
const rowSql = (a: string) => `(case when ${a}.raw_amount is null or ${a}.raw_amount = 'null'::jsonb or ${a}.raw_amount ->> 'value' is null then ${a}.amount else (${a}.raw_amount ->> 'value')::numeric end)`
export const capturedSumSql = (p: string) => `(select coalesce(sum(${rowSql("cx")}), 0) from capture cx where cx.payment_id = ${p}.id and cx.deleted_at is null)`
// Medusa commits the refund row BEFORE it calls the provider, so a row alone never proves that money went back. Only a row
// the Refund form has acknowledged on the payment counts (the proof cancellation uses, refund-payment.ts).
const confirmedRefundSql = (p: string) => {
  const operation = `${p}.metadata -> 'staff_refund_operations' -> (rx.metadata -> 'staff_refund_operation' ->> 'key')`
  return `${operation} ->> 'refund_id' = rx.id and (${operation} ->> 'cleared') is distinct from 'true'`
}
export const refundedSumSql = (p: string) => `(select coalesce(sum(${rowSql("rx")}), 0) from refund rx where rx.payment_id = ${p}.id and rx.deleted_at is null and ${confirmedRefundSql(p)})`
/** Two json_build_object pairs to append to a payment's JSON, read back by isFullyRefunded. */
export const paymentMoneyJsonSql = (p: string) => `'captured_total', ${capturedSumSql(p)}::text, 'refunded_total', ${refundedSumSql(p)}::text`
/** True when the order (alias `o`) is refunded in full: original total above zero, some captured money, none left. */
export const fullyRefundedSql = (o: string) => {
  const live = (extra: string) => `exists (select 1 from order_payment_collection opcr
             join payment pr on pr.payment_collection_id = opcr.payment_collection_id and pr.deleted_at is null
             join payment_collection pcr on pcr.id = opcr.payment_collection_id and pcr.deleted_at is null
            where opcr.order_id = ${o}.id and opcr.deleted_at is null and pr.canceled_at is null and ${extra})`
  return `(coalesce(${PAID_CHECK_TOTAL_SQL.replace("= ?", `= ${o}.id`)}, 0) > 0
          and ${live(`${capturedSumSql("pr")} > 0`)}
          and not ${live(`(${capturedSumSql("pr")} - ${refundedSumSql("pr")} > 0 or (pr.captured_at is not null and ${capturedSumSql("pr")} = 0))`)})`
}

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

type MoneyRow = { amount?: unknown; raw_amount?: unknown }
type RefundRow = MoneyRow & { id?: unknown; metadata?: Record<string, unknown> | null }

export type GuardedPayment = {
  provider_id: string
  amount?: unknown
  raw_amount?: unknown
  captured_at?: unknown
  canceled_at?: unknown
  /** Capture and refund rows of the payment (graph reads) ... */
  captures?: MoneyRow[] | null
  refunds?: RefundRow[] | null
  /** Holds the acknowledgement of each refund made through the Refund form. */
  metadata?: Record<string, unknown> | null
  /** ... or their exact sums as decimal text (the SQL readers, CAPTURED_SUM_SQL / REFUNDED_SUM_SQL). */
  captured_total?: unknown
  refunded_total?: unknown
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

/** Row amount with the guard's precedence (raw_amount ?? amount), as an exact decimal; null when unreadable. */
function rowAmount(row: MoneyRow): unknown {
  const raw = row.raw_amount
  const value = raw && typeof raw === "object" && "value" in raw ? (raw as { value: unknown }).value : raw
  const pick = value ?? row.amount
  return pick === null || pick === undefined || pick === "" ? null : pick
}

function sumOf(rows: MoneyRow[] | null | undefined, total: unknown): ReturnType<typeof MathBN.convert> | null {
  if (total !== undefined && total !== null && total !== "") {
    return Number.isFinite(Number(total)) ? MathBN.convert(total as never) : null
  }
  if (!rows) return null
  let sum = MathBN.convert(0)
  for (const row of rows) {
    const amount = rowAmount(row)
    if (amount === null) return null
    if (!Number.isFinite(Number(amount))) return null
    sum = MathBN.add(sum, amount as never)
  }
  return sum
}

/** Twin of confirmedRefundSql: the provider's answer to this refund was recorded on the payment. */
function isConfirmedRefund(payment: GuardedPayment, refund: RefundRow): boolean {
  const key = (refund.metadata?.staff_refund_operation as { key?: string } | undefined)?.key
  const operations = payment.metadata?.staff_refund_operations as Record<string, { refund_id?: unknown; cleared?: unknown } | null> | undefined
  const operation = key ? operations?.[key] : undefined
  return !!operation && !!refund.id && operation.refund_id === refund.id && operation.cleared !== true
}

/**
 * True when CONFIRMED refunds cover ALL the captured money of an order whose original total is above zero. The arithmetic is the
 * cancellation guard's (refund-payment.ts): raw captures minus raw refunds PER PAYMENT, unrounded, so a left-over
 * fraction of a cent keeps the order "not fully refunded" exactly as it keeps cancellation refused. A partial refund,
 * a refund the provider never confirmed, a free order, an unknown total or payment data that was not loaded all answer
 * false (never block on a guess: a paid order must not vanish from packing).
 */
export function isFullyRefunded(order: Pick<GuardedOrder, "total" | "payment_collections">): boolean {
  if (order.total === null || order.total === undefined || order.total === "") return false
  const total = numeric(order.total)
  if (!Number.isFinite(total) || total <= 0) return false
  const live = (order.payment_collections ?? []).flatMap((c) => c?.payments ?? []).filter((p) => !p.canceled_at)
  let anyCaptured = false
  for (const payment of live) {
    const captured = sumOf(payment.captures, payment.captured_total)
    const refunded = sumOf(payment.refunds?.filter((row) => isConfirmedRefund(payment, row)), payment.refunded_total)
    // Not loaded or unreadable: unknown, so not "fully refunded".
    if (captured === null || refunded === null) return false
    if (MathBN.gt(captured, 0)) anyCaptured = true
    // A capture date without rows is money held, as cancellation reads it.
    else if (payment.captured_at) return false
    if (MathBN.gt(MathBN.sub(captured, refunded), 0)) return false
  }
  return anyCaptured
}

/** The reason a NEW fulfillment (new package to pack) is refused: unpaid, or refunded in full. Null when it may go ahead. */
export function orderReadyBlock(order: Pick<GuardedOrder, "total" | "payment_collections">): string | null {
  return orderPaymentBlock(order) ?? (isFullyRefunded(order) ? REFUNDED_FULFILLMENT_MESSAGE : null)
}

/** Paid and not refunded in full: the order is still "ready" for the pack, pick and dispatch lists. */
export function isOrderReady(order: Pick<GuardedOrder, "total" | "payment_collections">): boolean {
  return orderReadyBlock(order) === null
}

/** Paid by the shared rule. */
export function isOrderPaid(order: Pick<GuardedOrder, "total" | "payment_collections">): boolean {
  return orderPaymentBlock(order) === null
}

/**
 * The refusal for an order as it stands, or null when fulfillment may go ahead. Pure.
 * `newPackage` (creating a NEW fulfillment) also refuses an order refunded in full; shipping or delivering a package that
 * already exists does not (the goods are packed and may still be sent), so it keeps the plain paid rule.
 */
export function fulfillmentBlock(order: GuardedOrder, options: { newPackage?: boolean } = {}): string | null {
  if (isLegacyOrder(order as Parameters<typeof isLegacyOrder>[0])) {
    return IMPORTED_ORDER_FULFILLMENT_MESSAGE
  }
  return options.newPackage ? orderReadyBlock(order) : orderPaymentBlock(order)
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
      "payment_collections.payments.captures.amount",
      "payment_collections.payments.captures.raw_amount",
      "payment_collections.payments.metadata",
      "payment_collections.payments.refunds.id",
      "payment_collections.payments.refunds.metadata",
      "payment_collections.payments.refunds.amount",
      "payment_collections.payments.refunds.raw_amount",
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
export async function assertPaidForFulfillment(
  container: MedusaContainer,
  orderId: string,
  options: { newPackage?: boolean } = {}
): Promise<void> {
  const order = await loadOrder(container, orderId)
  if (!order) {
    return
  }
  const message = fulfillmentBlock(order, options)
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
    // POST /admin/orders/:id/fulfillments (no :fulfillment_id) creates a NEW package: an order refunded in full is
    // refused too. Shipping or delivering a package that already exists keeps the plain paid rule.
    await assertPaidForFulfillment(req.scope, req.params.id, { newPackage: !req.params.fulfillment_id })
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
