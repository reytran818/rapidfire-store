import { MedusaError } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { checkReceivedAmount, formatUsdCents } from "../../lib/amount"
import { decideCapture, normalizeTxnId } from "../../lib/decisions"
import type { LoadedCashApp } from "../../lib/load"
import { resolveLedger } from "../../lib/load"
import { isCashAppProviderId } from "../../lib/session"

export type ValidateCaptureInput = {
  loaded: LoadedCashApp
  amount_received: string
  cashapp_txn_id?: string | null
}

export type ValidateCaptureResult = { capture: boolean; already_captured: boolean; bookkeeping_only?: boolean }

export const TXN_ID_REQUIRED =
  "Enter the Cash App transaction ID of the deposit. One deposit can confirm only one order, so Mark paid needs it."

const REFUSALS: Record<string, string> = {
  canceled: "This payment was canceled and cannot be marked paid.",
  order_canceled: "This order was canceled and cannot be marked paid.",
  not_cashapp: "This is not a Cash App payment.",
}

export const validateCashAppCaptureStep = createStep(
  "validate-cash-app-capture",
  async (input: ValidateCaptureInput, { container }) => {
    const { payment, order } = input.loaded
    const decision = decideCapture({
      payment,
      isCashApp: isCashAppProviderId(payment.provider_id),
      orderStatus: order?.status,
      collectionStatus: payment.payment_collection_status,
    })
    const txnId = normalizeTxnId(input.cashapp_txn_id)
    // Required, so one deposit can confirm one order. A captured repair retry keeps working without it
    // when the ledger row already holds the id (the reserve step never replaces it).
    const recorded = normalizeTxnId(input.loaded.record?.cashapp_txn_id)
    if (!txnId && decision.action !== "refuse" && !(decision.action === "noop" && recorded)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, TXN_ID_REQUIRED)
    }
    if (decision.action === "noop") {
      return new StepResponse<ValidateCaptureResult>({ capture: false, already_captured: true, bookkeeping_only: decision.bookkeeping_only })
    }
    if (decision.action === "refuse") {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSALS[decision.reason])
    }
    if (!order) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "This payment has no order yet; only placed orders can be marked paid."
      )
    }

    const check = checkReceivedAmount(payment.amount_cents, input.amount_received)
    if (!check.ok) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        check.reason === "invalid"
          ? "Enter the amount you received in Cash App, for example 54.98."
          : `The amount received (${formatUsdCents(check.received_cents ?? 0)}) does not match the order total (${formatUsdCents(check.expected_cents)}). Nothing was captured: edit the order or refund the difference first.`
      )
    }

    if (txnId) {
      // Early, friendly refusal. The unique index (reserve-cashapp-txn step) is the real guard.
      const ledger = resolveLedger(container)
      const [used] = await ledger.listCashAppPayments(
        { cashapp_txn_id: txnId },
        { take: 1, select: ["id", "reference", "order_id"] }
      )
      if (used && used.id !== input.loaded.record?.id) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `This Cash App transaction id was already used for payment ${used.reference}.`
        )
      }
    }
    return new StepResponse<ValidateCaptureResult>({ capture: true, already_captured: false })
  }
)
