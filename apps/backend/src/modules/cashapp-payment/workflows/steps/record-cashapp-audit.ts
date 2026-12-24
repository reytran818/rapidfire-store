import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { ensureLedgerRow } from "../../lib/ledger-row"
import type { LoadedCashApp } from "../../lib/load"
import { resolveLedger } from "../../lib/load"
import type { CashAppPaymentRecord } from "../../lib/ledger-types"

export type RecordCashAppAuditInput = {
  loaded: LoadedCashApp
  action: "marked_paid" | "canceled_unpaid" | "auto_canceled" | "customer_reported"
  actor_type: "staff" | "system" | "customer"
  actor_id?: string | null
  cashapp_txn_id?: string | null
  note?: string | null
  reported_name?: string | null
  reason?: string | null
  /** customer_reported only: false when the report must not extend the auto-cancel deadline. */
  grace_allowed?: boolean
}

/**
 * Writes the audit row and the staff-only fields on the cashAppLedger record.
 * Never touches order or customer metadata (customers can read those).
 */
export const recordCashAppAuditStep = createStep(
  "record-cash-app-audit",
  async (input: RecordCashAppAuditInput, { container }) => {
    const ledger = resolveLedger(container)
    const { payment, order } = input.loaded
    // A payment without a ledger row (placed before the ledger existed) gets one now.
    const ensured = await ensureLedgerRow(ledger, input.loaded)
    let record = ensured.record
    if (input.action === "marked_paid") {
      // The workflow input can precede a successful audit-field write whose event write failed.
      const [fresh] = await ledger.listCashAppPayments({ id: record.id }, { take: 1 })
      if (!fresh) {
        throw new Error("Cash App audit record is missing")
      }
      record = fresh
      const [event] = await ledger.listCashAppPaymentEvents({ cashapp_payment_id: record.id, action: "marked_paid" }, { take: 1 })
      if (event) {
        return new StepResponse({ recorded: true })
      }
    }
    const now = new Date()
    const update: Partial<CashAppPaymentRecord> & { id: string } = {
      id: record.id,
      payment_id: payment.id,
      order_id: order?.id ?? record.order_id,
    }
    if (input.action === "marked_paid") {
      update.status = "captured"
      update.captured_at = record.captured_at ?? payment.captured_at ?? now
      update.captured_by = record.captured_by ?? payment.captured_by ?? input.actor_id ?? null
      update.cashapp_txn_id = record.cashapp_txn_id ?? input.cashapp_txn_id ?? null
      update.staff_note = record.staff_note ?? input.note ?? null
    } else if (input.action === "canceled_unpaid" || input.action === "auto_canceled") {
      update.status = "canceled"
      update.canceled_at = record.canceled_at ?? now
      update.canceled_by = input.actor_id ?? (input.action === "auto_canceled" ? "system:auto-cancel" : null)
      update.cancel_reason = input.reason ?? input.note ?? null
    } else if (input.action === "customer_reported") {
      update.customer_reported_name = input.reported_name ?? null
      update.customer_reported_at = now
      update.customer_report_count = (record.customer_report_count ?? 0) + 1
      // Once denied, a later report cannot switch the extension back on.
      update.report_grace_denied = Boolean(record.report_grace_denied) || input.grace_allowed === false
    }
    await ledger.updateCashAppPayments(update)
    await ledger.createCashAppPaymentEvents({
      cashapp_payment_id: record.id,
      action: input.action,
      actor_type: input.actor_type,
      actor_id: input.action === "marked_paid" ? update.captured_by : input.actor_id ?? null,
      details: {
        order_id: order?.id ?? null,
        payment_id: payment.id,
        amount_cents: payment.amount_cents,
        ...((update.cashapp_txn_id ?? input.cashapp_txn_id) ? { cashapp_txn_id: update.cashapp_txn_id ?? input.cashapp_txn_id } : {}),
        ...((update.staff_note ?? input.note) ? { note: update.staff_note ?? input.note } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.reported_name ? { reported_name: input.reported_name } : {}),
        ...(input.action === "customer_reported" ? { grace_allowed: input.grace_allowed !== false } : {}),
      },
    })
    return new StepResponse({ recorded: true })
  }
)
