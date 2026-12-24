import { MedusaError, Modules } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import type { CashAppLedger, CashAppPaymentRecord } from "../../lib/ledger-types"
import { ensureLedgerRow } from "../../lib/ledger-row"
import type { LoadedCashApp } from "../../lib/load"
import { resolveLedger } from "../../lib/load"

export type ReserveCashAppTxnInput = {
  loaded: LoadedCashApp
  /** Already normalized (normalizeTxnId); null when staff gave none. */
  cashapp_txn_id: string | null
}

type Compensation = { payment_id: string; record_id: string; previous_txn_id: string | null; reserved: boolean }

export const TXN_ALREADY_USED = (reference: string | null) =>
  `This Cash App transaction id was already used for payment ${reference ?? "another order"}.`

/**
 * Runs BEFORE capturePaymentWorkflow. Makes sure the payment has its ledger
 * row (creating it if missing) and writes the normalized Cash App txn id on it.
 * The unique index on cashapp_txn_id is the real guard: if another row holds
 * the id, the write fails here and the capture never starts, so no money state
 * changes. Compensation releases the id only after re-reading a payment with no captures.
 */
export async function reserveTxn(
  ledger: CashAppLedger,
  input: ReserveCashAppTxnInput
): Promise<{ record: CashAppPaymentRecord; compensation: Compensation }> {
  const { record } = await ensureLedgerRow(ledger, input.loaded)
  // A captured retry repairs missing data, but never replaces the transfer already tied to the payment.
  const captured = Boolean(input.loaded.payment.captured_at || input.loaded.payment.capture_count)
  const txnId = captured && record.cashapp_txn_id ? record.cashapp_txn_id : input.cashapp_txn_id
  const compensation: Compensation = {
    payment_id: input.loaded.payment.id,
    record_id: record.id,
    previous_txn_id: record.cashapp_txn_id ?? null,
    reserved: false,
  }
  if (!txnId || record.cashapp_txn_id === txnId) {
    return { record, compensation }
  }
  try {
    const updated = await ledger.updateCashAppPayments({ id: record.id, cashapp_txn_id: txnId })
    return { record: { ...record, ...updated, cashapp_txn_id: txnId }, compensation: { ...compensation, reserved: true } }
  } catch (error) {
    const [holder] = await ledger
      .listCashAppPayments({ cashapp_txn_id: txnId }, { take: 1, select: ["id", "reference"] })
      .catch(() => [] as CashAppPaymentRecord[])
    if (holder && holder.id !== record.id) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, TXN_ALREADY_USED(holder.reference))
    }
    throw error
  }
}

export async function releaseTxn(
  ledger: CashAppLedger,
  compensation: Compensation | undefined,
  readPayment: (id: string) => Promise<{ captured_at?: unknown; captures?: unknown[] | null }>
): Promise<void> {
  if (!compensation?.reserved) {
    return
  }
  // Native capture has no compensation. A later audit failure must never free its transfer id.
  // Failed reads throw before any write: uncertain money state keeps the reservation.
  const payment = await readPayment(compensation.payment_id)
  if (payment.captured_at || payment.captures?.some(Boolean)) {
    return
  }
  await ledger.updateCashAppPayments({
    id: compensation.record_id,
    cashapp_txn_id: compensation.previous_txn_id,
  })
}

export const reserveCashAppTxnStep = createStep(
  "reserve-cash-app-txn",
  async (input: ReserveCashAppTxnInput, { container }) => {
    const { record, compensation } = await reserveTxn(resolveLedger(container), input)
    return new StepResponse(record, compensation)
  },
  async (compensation: Compensation | undefined, { container }) => {
    await releaseTxn(resolveLedger(container), compensation, (id) =>
      container.resolve(Modules.PAYMENT).retrievePayment(id, { relations: ["captures"] })
    )
  }
)
