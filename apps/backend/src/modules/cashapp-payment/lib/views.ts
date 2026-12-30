import { maskEmail } from "../../../lib/email/marketing-rules"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { centsToDecimal } from "./amount"
import { CANCELED_PAYMENT_LOOKBACK_MS, CashAppConfig } from "./config"
import { autoCancelHoursFor, reportedGraceHoursFor } from "./hours"
import type { CashAppPaymentEventRecord, CashAppPaymentRecord } from "./ledger-types"
import {
  LoadedCashApp,
  ORDER_FIELDS,
  PAYMENT_FIELDS,
  resolveLedger,
  toLoadedOrder,
  toLoadedPayment,
} from "./load"
import { addHours, buildPayUrl, CASHAPP_PROVIDER_ID } from "./session"
import { loadAll } from "../../../lib/admin/paging"


// Response shapes for the admin and store routes. Staff-only fields (who
// captured, Cash App transaction id, notes, audit events) are only ever put in
// the admin shape.

export type PaymentStatusLabel = "awaiting_payment" | "paid" | "canceled"

export function statusOf(loaded: Pick<LoadedCashApp, "payment" | "order">): PaymentStatusLabel {
  if (loaded.payment.captured_at) {
    return "paid"
  }
  if (loaded.payment.canceled_at || loaded.order?.status === "canceled") {
    return "canceled"
  }
  return "awaiting_payment"
}

/** The report time that extends the deadline: none when the report was not allowed to. */
export function graceReportedAt(record: CashAppPaymentRecord | null | undefined): Date | string | null {
  return record?.customer_reported_at && !record.report_grace_denied ? record.customer_reported_at : null
}

export function dueAt(
  placedAt: string,
  config: Pick<CashAppConfig, "autoCancelHours" | "reportedGraceHours" | "autoCancelChange" | "reportedGraceChange">,
  reportedAt?: Date | string | null
): string {
  const base = addHours(new Date(placedAt), autoCancelHoursFor(config, placedAt))
  return (reportedAt ? addHours(base, reportedGraceHoursFor(config, placedAt)) : base).toISOString()
}

const isoOrNull = (value: Date | string | null | undefined) =>
  value ? new Date(value).toISOString() : null

/** What the customer sees on the confirmation / order page. */
export function toStoreView(loaded: LoadedCashApp, config: CashAppConfig, now = new Date()) {
  const { payment, order, record } = loaded
  const cashtag = record?.cashtag ?? config.cashtag ?? null
  const status = statusOf(loaded)
  const payBy = order && status === "awaiting_payment" ? dueAt(order.created_at, config, graceReportedAt(record)) : null
  return {
    order_id: order?.id ?? null,
    status,
    reference: payment.reference ?? record?.reference ?? null,
    cashtag,
    recipient_name: config.recipientName ?? null,
    amount: centsToDecimal(payment.amount_cents),
    amount_cents: payment.amount_cents,
    currency_code: payment.currency_code,
    pay_url: cashtag ? buildPayUrl(cashtag, payment.amount_cents) : null,
    pay_by: payBy,
    // The time left by this server's clock: the clock of a phone can be wrong.
    pay_in_ms: payBy ? Math.max(0, new Date(payBy).getTime() - now.getTime()) : null,
    reported: Boolean(record?.customer_reported_at),
  }
}

export function toAdminView(
  loaded: LoadedCashApp,
  config: CashAppConfig,
  now: Date,
  events?: CashAppPaymentEventRecord[]
) {
  const { payment, order, record } = loaded
  const placedAt = order?.created_at ?? null
  return {
    payment_id: payment.id,
    order_id: order?.id ?? null,
    display_id: order?.display_id ?? null,
    email: order?.email ?? null,
    order_status: order?.status ?? null,
    active_fulfillments: order?.active_fulfillments ?? 0,
    status: statusOf(loaded),
    reference: payment.reference ?? record?.reference ?? null,
    cashtag: record?.cashtag ?? config.cashtag ?? null,
    amount: centsToDecimal(payment.amount_cents),
    amount_cents: payment.amount_cents,
    currency_code: payment.currency_code,
    placed_at: placedAt,
    age_hours: placedAt
      ? Math.max(0, Math.round(((now.getTime() - new Date(placedAt).getTime()) / 3_600_000) * 10) / 10)
      : null,
    auto_cancel_at:
      placedAt && statusOf(loaded) === "awaiting_payment"
        ? dueAt(placedAt, config, graceReportedAt(record))
        : null,
    report_extended_deadline: Boolean(record?.customer_reported_at && !record?.report_grace_denied),
    // The order is open but its Cash App payment was canceled: it can never be
    // marked paid. "Cancel unpaid" (or the auto-cancel job) cancels it.
    payment_canceled_order_open: Boolean(payment.canceled_at && order && order.status !== "canceled"),
    capture_count: payment.capture_count,
    customer_reported_name: record?.customer_reported_name ?? null,
    customer_reported_at: isoOrNull(record?.customer_reported_at),
    captured_at: payment.captured_at,
    captured_by: record?.captured_by ?? payment.captured_by ?? null,
    cashapp_txn_id: record?.cashapp_txn_id ?? null,
    staff_note: record?.staff_note ?? null,
    canceled_at: isoOrNull(record?.canceled_at) ?? payment.canceled_at,
    canceled_by: record?.canceled_by ?? null,
    cancel_reason: record?.cancel_reason ?? null,
    events: events?.filter((e) => e.action !== "capture_published").map((e) => ({
      action: e.action,
      actor_type: e.actor_type,
      actor_id: e.actor_id,
      details: e.details,
      created_at: isoOrNull(e.created_at),
    })),
  }
}

export type AdminCashAppView = ReturnType<typeof toAdminView>

/**
 * The admin view with the buyer's address masked unless the caller may see customer details
 * (`customers.export`: owner and manager). Reports for the packing and chasing roles carry ids and counts only.
 */
export function redactAdminEmail<T extends { email: string | null }>(view: T, canSeeEmail: boolean): T {
  if (canSeeEmail || !view.email) {
    return view
  }
  return { ...view, email: maskEmail(view.email) }
}

type RawPaymentWithOrder = Parameters<typeof toLoadedPayment>[0] & {
  payment_collection?: { order?: Parameters<typeof toLoadedOrder>[0] | null } | null
}

/**
 * Cash App orders staff must act on, oldest first: payments neither captured
 * nor canceled, plus open orders whose Cash App payment was canceled (they can
 * never be paid and are cancelled by the auto-cancel job).
 */
export async function listAwaitingCashApp(
  container: MedusaContainer,
  config: CashAppConfig,
  now: Date
): Promise<AdminCashAppView[]> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const fields = [...PAYMENT_FIELDS, ...ORDER_FIELDS.map((f) => `payment_collection.order.${f}`)]
  // Read in batches: the awaiting list shows every open payment, not the first 500.
  const [open, canceled] = await Promise.all([
    loadAll(async (skip, take) =>
      (
        await query.graph({
          entity: "payment",
          fields,
          filters: { provider_id: CASHAPP_PROVIDER_ID, captured_at: null, canceled_at: null } as never,
          pagination: { skip, take, order: { created_at: "ASC", id: "ASC" } },
        })
      ).data
    ),
    loadAll(async (skip, take) =>
      (
        await query.graph({
          entity: "payment",
          fields,
          filters: {
            provider_id: CASHAPP_PROVIDER_ID,
            captured_at: null,
            canceled_at: { $ne: null },
            created_at: { $gte: new Date(now.getTime() - CANCELED_PAYMENT_LOOKBACK_MS) },
          } as never,
          pagination: { skip, take, order: { created_at: "ASC", id: "ASC" } },
        })
      ).data
    ),
  ])
  const raws = [...open, ...canceled] as unknown as RawPaymentWithOrder[]
  const payments = raws.map((raw) => ({
    payment: toLoadedPayment(raw),
    order: raw.payment_collection?.order ? toLoadedOrder(raw.payment_collection.order) : null,
  }))

  const references = payments.map((p) => p.payment.reference).filter((r): r is string => !!r)
  const records = references.length
    ? await resolveLedger(container).listCashAppPayments({ reference: references }, { take: references.length })
    : []
  const byReference = new Map<string, CashAppPaymentRecord>(records.map((r) => [r.reference, r]))

  return payments
    .filter((p) => p.order && p.order.status !== "canceled")
    .sort((a, b) => Date.parse(a.order!.created_at) - Date.parse(b.order!.created_at))
    .map((p) =>
      toAdminView(
        { ...p, record: (p.payment.reference && byReference.get(p.payment.reference)) || null },
        config,
        now
      )
    )
}
