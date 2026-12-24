import { Modules } from "@medusajs/framework/utils"
import { maskEmail } from "./marketing-rules"
import { digest, type ResolverContainer, SUPERSEDED_MARKER } from "./send"

// The admin "Email log": one row per notification (a send attempt) as the notification module recorded it.
// Shows subject, template, status, time and the provider's message id; the recipient only masked; never the
// body (the local provider also keeps the plain text in `data`, which is never read here).

export type EmailLogRow = {
  id: string
  to: string
  template: string | null
  subject: string | null
  status: "pending" | "success" | "failure"
  created_at: string
  provider_message_id: string | null
  trigger: string | null
  resource_type: string | null
  resource_id: string | null
  /** A failed attempt that a later retry replaced; kept as history. */
  superseded: boolean
  retryable: boolean
  retry_note: string | null
}

type Row = {
  id: string
  to?: string | null
  template?: string | null
  status?: string | null
  created_at?: Date | string | null
  external_id?: string | null
  trigger_type?: string | null
  resource_type?: string | null
  resource_id?: string | null
  idempotency_key?: string | null
  data?: Record<string, unknown> | null
}

export const LOG_SELECT = [
  "id",
  "to",
  "template",
  "status",
  "created_at",
  "external_id",
  "trigger_type",
  "resource_type",
  "resource_id",
  "idempotency_key",
  "data",
]

/** Triggers whose handler can be replayed from the resource id alone (see retry.ts). */
export const REPLAYABLE_TRIGGERS = new Set([
  "order.placed",
  "order.canceled",
  "payment.captured",
  "shipment.created",
  "delivery.created",
  "payment.refunded",
  "customer.created",
])

const AUTOMATIC_TRIGGERS = new Set(["abandoned-cart", "cashapp-reminder"])

type RetryRow = Pick<Row, "trigger_type" | "status" | "resource_id" | "idempotency_key" | "data">

/** Only notification-owned context matching this exact key can replay a tracking resend. */
export function trackingResendContext(row: RetryRow): { fulfillmentId: string; trackingNumber: string } | null {
  const context = row.data?.tracking_resend as Record<string, unknown> | undefined
  if (row.trigger_type !== "shipment.created" ||
    typeof context?.fulfillmentId !== "string" || !context.fulfillmentId ||
    typeof context.trackingNumber !== "string" || !context.trackingNumber) {
    return null
  }
  return row.idempotency_key === `order-shipped:${context.fulfillmentId}:tracking:${digest(context.trackingNumber, 10)}`
    ? { fulfillmentId: context.fulfillmentId, trackingNumber: context.trackingNumber }
    : null
}

export function retryPlan(row: RetryRow): {
  retryable: boolean
  note: string | null
} {
  if (row.status !== "failure") {
    return { retryable: false, note: null }
  }
  if (row.idempotency_key?.includes(SUPERSEDED_MARKER)) {
    return { retryable: false, note: "Replaced by a later attempt" }
  }
  const trigger = row.trigger_type ?? ""
  if (trigger === "shipment.created" && row.idempotency_key?.startsWith("order-shipped:") &&
    row.idempotency_key.includes(":tracking:") && !trackingResendContext(row)) {
    return { retryable: false, note: "Use the order's Tracking action to resend this tracking email" }
  }
  if (REPLAYABLE_TRIGGERS.has(trigger) && row.resource_id) {
    return { retryable: true, note: null }
  }
  if (AUTOMATIC_TRIGGERS.has(trigger)) {
    return { retryable: false, note: "Sent again by the scheduled job" }
  }
  if (trigger === "auth.password_reset" || trigger === "marketing.opt_in") {
    return { retryable: false, note: "The link in it has expired; ask for a new one" }
  }
  return { retryable: false, note: "Not replayable from the log" }
}

export function toLogRow(n: Row): EmailLogRow {
  const plan = retryPlan(n)
  const subject = typeof n.data?.subject === "string" ? n.data.subject.slice(0, 200) : null
  return {
    id: n.id,
    to: maskEmail(n.to),
    template: n.template ?? null,
    subject,
    status: (n.status as EmailLogRow["status"]) ?? "pending",
    created_at: new Date(n.created_at ?? Date.now()).toISOString(),
    provider_message_id: n.external_id ?? null,
    trigger: n.trigger_type ?? null,
    resource_type: n.resource_type ?? null,
    resource_id: n.resource_id ?? null,
    superseded: Boolean(n.idempotency_key?.includes(SUPERSEDED_MARKER)),
    retryable: plan.retryable,
    retry_note: plan.note,
  }
}

type NotificationModule = {
  listAndCountNotifications: (
    filters: Record<string, unknown>,
    config: Record<string, unknown>
  ) => Promise<[Row[], number]>
}

const ORDER_ID_SHAPE = /^[A-Za-z0-9_-]{3,80}$/

export async function listEmailLog(
  container: ResolverContainer,
  args: { status?: string; template?: string; order_id?: string; limit?: number; offset?: number }
): Promise<{ rows: EmailLogRow[]; count: number }> {
  const notifications = container.resolve(Modules.NOTIFICATION) as NotificationModule
  const filters: Record<string, unknown> = { channel: "email" }
  if (args.status && ["pending", "success", "failure"].includes(args.status)) {
    filters.status = args.status
  }
  if (args.template && /^[a-z0-9-]{1,60}$/.test(args.template)) {
    filters.template = args.template
  }
  if (args.order_id !== undefined) {
    // Every order email is logged against its order (resource type "order"). An id that cannot be one matches nothing.
    filters.resource_type = "order"
    filters.resource_id = ORDER_ID_SHAPE.test(args.order_id) ? args.order_id : "__no_such_order__"
  }
  const [rows, count] = await notifications.listAndCountNotifications(filters, {
    select: LOG_SELECT,
    order: { created_at: "DESC" },
    take: Math.min(Math.max(args.limit ?? 50, 1), 200),
    skip: Math.max(args.offset ?? 0, 0),
  })
  return { rows: rows.map(toLogRow), count }
}
