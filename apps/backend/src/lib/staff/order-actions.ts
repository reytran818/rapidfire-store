import { createOrderFulfillmentWorkflow, createOrderShipmentWorkflow } from "@medusajs/core-flows"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { assertPaidForFulfillment } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import { WAREHOUSE_NAME } from "../forecasting/config"
import { correctTracking } from "../tracking/correct"
import { IMPORTED_HISTORY_MESSAGE, isImportedFacts } from "./order-views"
import { buildCustomerTracking } from "../tracking/customer-tracking"
import { writeShipmentTracking } from "../tracking/write-labels"
import { handleShipmentCreated } from "../email/order-emails"
import { buildTrackingUrl, CARRIERS, type Carrier, resolveTracking, validateTrackingNumber } from "../tracking/carriers"

// Staff order actions that go through Medusa's own workflows (never direct database writes): fulfil every open
// item, mark a fulfillment shipped (with an optional tracking number), used by the bulk tool and the order
// "Add tracking" widget. The Cash App rule (no fulfilment before the payment is captured) is applied here too, in
// front of the workflow, exactly as the admin route does (src/api/middlewares.ts).

export type OrderForActions = {
  id: string
  display_id: number | null
  status: string | null
  custom_display_id: string | null
  legacy_order_id: unknown
  legacy_order_number: unknown
  shipping_option_id: string | null
  items: Array<{ id: string; quantity: number; fulfilled: number }>
  fulfillments: Array<{
    id: string
    shipped_at: string | null
    delivered_at: string | null
    canceled_at: string | null
    /** The fulfillment's own bag (carries the customer-visible tracking list). */
    meta: Record<string, unknown> | null
    items: Array<{ line_item_id: string; quantity: number }>
    labels: Array<{ id: string; tracking_number: string; tracking_url: string; label_url: string }>
  }>
}

type Row = Record<string, any>
type QueryLike = { graph: (a: { entity: string; fields: string[]; filters: Record<string, unknown> }) => Promise<{ data: Row[] }> }

export const ORDER_ACTION_FIELDS = [
  "id",
  "display_id",
  "status",
  "custom_display_id",
  "metadata",
  "items.id",
  "items.quantity",
  "items.detail.quantity",
  "items.detail.fulfilled_quantity",
  "shipping_methods.shipping_option_id",
  "fulfillments.id",
  "fulfillments.shipped_at",
  "fulfillments.delivered_at",
  "fulfillments.canceled_at",
  "fulfillments.metadata",
  "fulfillments.items.line_item_id",
  "fulfillments.items.quantity",
  "fulfillments.labels.id",
  "fulfillments.labels.tracking_number",
  "fulfillments.labels.tracking_url",
  "fulfillments.labels.label_url",
]

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null)

export function toOrderForActions(raw: Row): OrderForActions {
  return {
    id: raw.id,
    display_id: raw.display_id ?? null,
    status: raw.status ?? null,
    custom_display_id: raw.custom_display_id ?? null,
    legacy_order_id: raw.metadata?.legacy_order_id ?? null,
    legacy_order_number: raw.metadata?.legacy_order_number ?? null,
    shipping_option_id: raw.shipping_methods?.[0]?.shipping_option_id ?? null,
    items: (raw.items ?? []).map((i: Row) => ({
      id: i.id,
      quantity: Number(i.detail?.quantity ?? i.quantity ?? 0),
      fulfilled: Number(i.detail?.fulfilled_quantity ?? 0),
    })),
    fulfillments: (raw.fulfillments ?? []).map((f: Row) => ({
      id: f.id,
      shipped_at: iso(f.shipped_at),
      delivered_at: iso(f.delivered_at),
      canceled_at: iso(f.canceled_at),
      meta: f.metadata ?? null,
      items: (f.items ?? []).map((fi: Row) => ({ line_item_id: fi.line_item_id, quantity: Number(fi.quantity ?? 0) })),
      labels: (f.labels ?? []).map((l: Row) => ({
        id: l.id,
        tracking_number: l.tracking_number ?? "",
        tracking_url: l.tracking_url ?? "",
        label_url: l.label_url ?? "",
      })),
    })),
  }
}

/** Quantity still to fulfil per line item (only lines with something left). Pure. */
export function planFulfilment(order: OrderForActions): Array<{ id: string; quantity: number }> {
  if (order.status === "canceled" || order.status === "archived") {
    return []
  }
  return order.items
    .map((i) => ({ id: i.id, quantity: Math.max(0, i.quantity - i.fulfilled) }))
    .filter((i) => i.quantity > 0)
}

/** Fulfillments that exist but have not shipped and are not canceled. Pure. */
export function openFulfillments(order: OrderForActions): OrderForActions["fulfillments"] {
  return order.fulfillments.filter((f) => !f.shipped_at && !f.canceled_at)
}

export async function loadOrderForActions(container: Pick<MedusaContainer, "resolve">, orderId: string): Promise<OrderForActions> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const { data } = await query.graph({ entity: "order", fields: ORDER_ACTION_FIELDS, filters: { id: orderId } })
  if (!data[0]) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "That order does not exist")
  }
  return toOrderForActions(data[0])
}

/** The stock location orders ship from: the named warehouse, else the only location. */
export async function warehouseLocationId(container: Pick<MedusaContainer, "resolve">): Promise<string> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const { data } = await query.graph({ entity: "stock_location", fields: ["id", "name"], filters: {} })
  const named = data.find((l) => l.name === WAREHOUSE_NAME)
  const id = named?.id ?? (data.length === 1 ? data[0].id : undefined)
  if (!id) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "No stock location to fulfil from. Fulfil this order from its own page.")
  }
  return id
}

export type TrackingInput = { carrier?: Carrier | null; tracking_number?: string | null }

/** Validates what staff typed and returns the label to store (number + carrier link), or null for "no tracking". */
export function labelFor(input: TrackingInput): { tracking_number: string; tracking_url: string; label_url: string } | null {
  const raw = input.tracking_number?.trim()
  if (!raw) {
    return null
  }
  const carrier = input.carrier && (CARRIERS as readonly string[]).includes(input.carrier) ? input.carrier : null
  const detected = carrier ?? resolveTracking({ trackingNumber: raw }).carrier ?? "other"
  const check = validateTrackingNumber(carrier ?? (detected as Carrier), raw)
  if (!check.ok) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, check.message)
  }
  return { tracking_number: check.number, tracking_url: buildTrackingUrl(detected as Carrier, check.number), label_url: "" }
}

export type ActionResult = { order_id: string; display_id: number | null; status: "done" | "skipped" | "failed"; message: string }

export const orderActionLockKey = (orderId: string) => `staff-order-ops:${orderId}`

export async function withOrderLock<T>(container: Pick<MedusaContainer, "resolve">, orderId: string, fn: () => Promise<T>): Promise<T> {
  const locking = container.resolve(Modules.LOCKING) as { execute: <R>(key: string, job: () => Promise<R>, opts?: { timeout?: number }) => Promise<R> }
  return locking.execute(orderActionLockKey(orderId), fn, { timeout: 20 })
}

/** Create one fulfillment with every open item. Skips (does not fail) when there is nothing to fulfil. */
export async function fulfilOrder(
  container: MedusaContainer,
  orderId: string,
  actorId: string,
  options: { noNotification?: boolean } = {}
): Promise<ActionResult> {
  return withOrderLock(container, orderId, async () => {
    const order = await loadOrderForActions(container, orderId)
    const base = { order_id: orderId, display_id: order.display_id }
    if (isImportedFacts(order.custom_display_id, order.legacy_order_id, order.legacy_order_number)) {
      return { ...base, status: "skipped" as const, message: IMPORTED_HISTORY_MESSAGE }
    }
    if (order.status === "canceled") {
      return { ...base, status: "skipped" as const, message: "Order is canceled" }
    }
    const items = planFulfilment(order)
    if (!items.length) {
      return { ...base, status: "skipped" as const, message: "Nothing left to fulfil" }
    }
    // Same rule as POST /admin/orders/:id/fulfillments: a Cash App order must be marked paid first.
    await assertPaidForFulfillment(container, orderId, { newPackage: true })
    const locationId = await warehouseLocationId(container)
    await createOrderFulfillmentWorkflow(container).run({
      input: {
        order_id: orderId,
        created_by: actorId,
        location_id: locationId,
        ...(order.shipping_option_id ? { shipping_option_id: order.shipping_option_id } : {}),
        items,
        no_notification: options.noNotification ?? true,
      },
    })
    return { ...base, status: "done" as const, message: `Fulfilled ${items.length} item line${items.length === 1 ? "" : "s"}` }
  })
}

/** Mark each open fulfillment shipped; the optional tracking goes on the first one. Skips when none are open. */
export async function shipOrder(
  container: MedusaContainer,
  orderId: string,
  actorId: string,
  options: { tracking?: TrackingInput; noNotification?: boolean; fulfillmentId?: string; replaceTracking?: boolean } = {}
): Promise<ActionResult> {
  const label = labelFor(options.tracking ?? {})
  return withOrderLock(container, orderId, async () => {
    const order = await loadOrderForActions(container, orderId)
    const base = { order_id: orderId, display_id: order.display_id }
    if (isImportedFacts(order.custom_display_id, order.legacy_order_id, order.legacy_order_number)) {
      return { ...base, status: "skipped" as const, message: IMPORTED_HISTORY_MESSAGE }
    }
    if (order.status === "canceled") {
      return { ...base, status: "skipped" as const, message: "Order is canceled" }
    }
    const target = options.fulfillmentId ? order.fulfillments.find((f) => f.id === options.fulfillmentId) : undefined
    if (target && target.shipped_at && !target.canceled_at) {
      // Already shipped: only a tracking correction is possible (no shipment workflow, no email, no stock effect).
      if (!label) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, "That fulfillment already shipped. Enter a tracking number to correct its tracking.")
      }
      await correctTracking(container, target, label, options.replaceTracking ?? false)
      return { ...base, status: "done" as const, message: "Tracking updated on the shipped fulfillment (the customer is not emailed again)" }
    }
    let open = openFulfillments(order)
    if (options.fulfillmentId) {
      open = open.filter((f) => f.id === options.fulfillmentId)
      if (!open.length) {
        throw new MedusaError(MedusaError.Types.NOT_FOUND, "That fulfillment is not open (already shipped or canceled)")
      }
    }
    if (!open.length) {
      return { ...base, status: "skipped" as const, message: "No fulfillment waiting to ship" }
    }
    await assertPaidForFulfillment(container, orderId)
    for (const [index, fulfillment] of open.entries()) {
      await createOrderShipmentWorkflow(container).run({
        input: {
          order_id: orderId,
          fulfillment_id: fulfillment.id,
          created_by: actorId,
          items: fulfillment.items.filter((i) => !!i.line_item_id).map((i) => ({ id: i.line_item_id, quantity: i.quantity })),
          labels: [...fulfillment.labels, ...(index === 0 && label ? [label] : [])],
          no_notification: options.noNotification ?? false,
        },
      })
    }
    return {
      ...base,
      status: "done" as const,
      message: `Marked ${open.length} shipment${open.length === 1 ? "" : "s"} shipped${label ? " with tracking" : " (no tracking yet: add it from the order, audit F3)"}`,
    }
  })
}

type Label = { tracking_number: string; tracking_url: string; label_url: string }

/** Pure: can this label be added to that fulfillment, and with which full label list? */
export function planAddTracking(
  order: OrderForActions,
  fulfillmentId: string,
  label: Label
):
  | { ok: true; unchanged: boolean; labels: OrderForActions["fulfillments"][number]["labels"] }
  | { ok: false; message: string } {
  const fulfillment = order.fulfillments.find((f) => f.id === fulfillmentId)
  if (!fulfillment || fulfillment.canceled_at) {
    return { ok: false, message: "That fulfillment does not exist on this order or was canceled" }
  }
  if (!fulfillment.shipped_at) {
    return { ok: false, message: "That fulfillment has not shipped yet. Ship it with the tracking number instead" }
  }
  if (fulfillment.labels.some((l) => l.tracking_number === label.tracking_number)) {
    return { ok: true, unchanged: true, labels: fulfillment.labels }
  }
  // A blank placeholder label (no number, no link) is replaced; real labels are kept.
  const kept = fulfillment.labels.filter((l) => l.tracking_number || l.tracking_url)
  return { ok: true, unchanged: false, labels: [...kept, { id: "", ...label }] }
}

/**
 * Adds a tracking number to a fulfillment that is already marked shipped (bulk ship or the core "Mark as shipped" send
 * the shipped email without one). Updates the label and the customer-visible tracking, under the same per-order lock as
 * the other order actions, and re-sends the shipped email only when `resendEmail` is true (a distinct idempotency key per
 * number, so it is not swallowed by the first email's key).
 */
export async function addTrackingToShipped(
  container: MedusaContainer,
  orderId: string,
  options: { fulfillmentId: string; tracking: TrackingInput; resendEmail?: boolean; replaceExisting?: boolean }
): Promise<ActionResult> {
  const label = labelFor(options.tracking)
  if (!label) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Enter a tracking number")
  }
  return withOrderLock(container, orderId, async () => {
    const order = await loadOrderForActions(container, orderId)
    const base = { order_id: orderId, display_id: order.display_id }
    if (order.status === "canceled") {
      return { ...base, status: "skipped" as const, message: "Order is canceled" }
    }
    const planningOrder = options.replaceExisting
      ? { ...order, fulfillments: order.fulfillments.map((f) => f.id === options.fulfillmentId ? { ...f, labels: [] } : f) }
      : order
    const plan = planAddTracking(planningOrder, options.fulfillmentId, label)
    if (!plan.ok) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, plan.message)
    }
    if (plan.unchanged && !options.resendEmail) {
      return { ...base, status: "skipped" as const, message: "That tracking number is already on the shipment" }
    }
    if (!plan.unchanged) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
      const { data } = await query.graph({ entity: "fulfillment", fields: ["id", "metadata"], filters: { id: options.fulfillmentId } })
      const customer = buildCustomerTracking(
        plan.labels.map((l) => ({ id: l.id, tracking_number: l.tracking_number, tracking_url: l.tracking_url, label_url: l.label_url })),
        (data[0]?.metadata as Record<string, unknown> | null | undefined) ?? null
      )
      await writeShipmentTracking(container, options.fulfillmentId, customer.labels, customer.metadata)
    }
    let message = plan.unchanged ? "Tracking already on the shipment" : "Tracking added"
    if (options.resendEmail) {
      // The send path never throws; it says whether a message actually went out (no provider, no email, imported order: it did not).
      const outcome = await handleShipmentCreated(container as never, { id: options.fulfillmentId }, undefined, { idempotencySuffix: label.tracking_number })
      message += outcome === "sent" ? " and the customer was emailed" : ". No email was sent to the customer (no address, no email provider, or the send failed)"
    }
    return { ...base, status: "done" as const, message }
  })
}
