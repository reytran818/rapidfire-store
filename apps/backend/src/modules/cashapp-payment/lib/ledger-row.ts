import { loadCashAppConfig } from "./config"
import type { CashAppLedger, CashAppPaymentRecord, CashAppPaymentStatus } from "./ledger-types"
import type { LoadedCashApp } from "./load"
import { generateUniqueReference, isValidReference } from "./reference"
import { addHours } from "./session"

/**
 * Returns the payment's cashAppLedger row, creating it when it is missing
 * (an order placed before the ledger existed, or a row lost to an error), so
 * staff actions always leave who/when/txn id in the ledger, never nowhere.
 * Status mirrors Medusa's payment, which stays the source of truth.
 */
export async function ensureLedgerRow(
  ledger: CashAppLedger,
  loaded: Pick<LoadedCashApp, "payment" | "order" | "record">,
  now: Date = new Date()
): Promise<{ record: CashAppPaymentRecord; created: boolean }> {
  if (loaded.record) {
    return { record: loaded.record, created: false }
  }
  const { payment, order } = loaded
  if (payment.payment_session_id) {
    const [bySession] = await ledger.listCashAppPayments(
      { payment_session_id: payment.payment_session_id },
      { take: 1, order: { created_at: "DESC" } }
    )
    if (bySession) {
      return { record: bySession, created: false }
    }
  }

  const config = loadCashAppConfig(process.env)
  const status: CashAppPaymentStatus = payment.captured_at
    ? "captured"
    : payment.canceled_at
      ? "canceled"
      : order
        ? "placed"
        : "pending"
  const placedAt = order ? new Date(order.created_at) : null
  const data: Partial<CashAppPaymentRecord> = {
    payment_collection_id: payment.payment_collection_id,
    payment_session_id: payment.payment_session_id,
    payment_id: payment.id,
    order_id: order?.id ?? null,
    cashtag: config.cashtag ?? "unknown",
    amount_cents: payment.amount_cents,
    currency_code: payment.currency_code,
    status,
    placed_at: placedAt,
    expires_at: addHours(placedAt ?? now, config.autoCancelHours),
  }

  const isTaken = async (candidate: string) =>
    (await ledger.listCashAppPayments({ reference: candidate }, { take: 1, select: ["id"] })).length > 0

  // Keep the reference the customer was shown when it is still free.
  let reference =
    payment.reference && isValidReference(payment.reference) && !(await isTaken(payment.reference))
      ? payment.reference
      : await generateUniqueReference(isTaken)
  for (let attempt = 0; ; attempt++) {
    try {
      const record = await ledger.createCashAppPayments({ ...data, reference })
      return { record, created: true }
    } catch (error) {
      if (attempt >= 1) {
        throw error
      }
      reference = await generateUniqueReference(isTaken)
    }
  }
}
