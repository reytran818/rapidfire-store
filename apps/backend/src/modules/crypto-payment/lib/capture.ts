import { CRYPTO_PAYMENT_PROVIDER_ID } from "../../../lib/payment-providers"
import { type CryptoSessionData, hasValidVerification } from "./session"

// A verified crypto transfer is captured through Medusa's own capture, so the
// payment and the order read "captured" (the collection becomes completed, which
// packing, reports and forecasts count as paid). The capture amount is the
// payment amount, which is the order total the buyer was quoted; the dust offset
// lives only in the coin amount on-chain and is never captured here.
// Pure rules and the sweep live here; lib/capture-container.ts wires them to Medusa.

/** Who the capture is recorded as (captures.created_by). */
export const CRYPTO_CAPTURE_BY = "crypto-auto-capture"

/** Staff alert kind for a capture that failed; emailed once per payment session. */
export const CRYPTO_CAPTURE_FAILED_KIND = "crypto_capture_failed"

export type CaptureCandidate = {
  id: string
  provider_id: string
  amount: unknown
  captured_at: unknown
  canceled_at: unknown
  data: unknown
  order_id: string | null
  order_status: string | null
  created_at?: unknown
}

export type CaptureDeps = {
  /** HMAC key of the crypto verification; without it nothing is due. */
  secret: string | undefined
  /** Runs fn while holding a lock on key, so two captures of one payment never overlap. */
  lock: <T>(key: string, fn: () => Promise<T>) => Promise<T>
  /** Open crypto payments on open orders, oldest first; `orderId` narrows to one order. */
  listCandidates: (filter: { orderId: string | null; createdAfter: Date | null; limit: number }) => Promise<CaptureCandidate[]>
  /** The payment as it is now (read under the lock). */
  load: (paymentId: string) => Promise<CaptureCandidate | null>
  /** Medusa's capturePaymentWorkflow for this payment. Throws when the capture fails. */
  capture: (paymentId: string) => Promise<void>
  /** Staff alert for a failed capture. Errors are logged and never stop the sweep. */
  alertFailure: (candidate: CaptureCandidate, error: Error) => Promise<void>
  log?: (line: string) => void
}

/** "locked": another process held the payment's lock for the whole wait; nothing was done and the next run retries. */
export type CaptureOutcome = "captured" | "already_captured" | "not_due" | "locked"

/** The locking module's acquire timeout ("Timed-out acquiring lock.", a CONFLICT in Redis, a plain Error in memory). */
export function isLockTimeout(error: unknown): boolean {
  return error instanceof Error && /timed-out acquiring lock/i.test(error.message)
}

export type SweepOptions = {
  orderId?: string | null
  /** Only payments created at or after this time (the job); omit for the backfill. */
  createdAfter?: Date | null
  limit: number
  dryRun?: boolean
}

export type SweepSummary = {
  dry_run: boolean
  candidates: number
  due: number
  captured: number
  already_captured: number
  /** Skipped because another process held the lock; retried on the next run. Not a failure, never alerted. */
  locked: number
  failed: number
}

export function sessionIdOf(candidate: Pick<CaptureCandidate, "data">): string | null {
  const data = candidate.data as Partial<CryptoSessionData> | null | undefined
  return typeof data?.session_id === "string" ? data.session_id : null
}

function positive(amount: unknown): boolean {
  const value = amount && typeof amount === "object" && "value" in amount ? (amount as { value: unknown }).value : amount
  const number = Number(value)
  return Number.isFinite(number) && number > 0
}

/** True when the payment is a crypto payment that the server verified on-chain, is not captured or canceled, and belongs to an open order. */
export function isCaptureDue(candidate: CaptureCandidate, secret: string | undefined): boolean {
  return (
    candidate.provider_id === CRYPTO_PAYMENT_PROVIDER_ID &&
    !candidate.captured_at &&
    !candidate.canceled_at &&
    candidate.order_status !== "canceled" &&
    positive(candidate.amount) &&
    hasValidVerification(candidate.data as Partial<CryptoSessionData>, secret)
  )
}

/** Captures one payment when it is still due, once, however many callers ask at the same time. */
export async function captureVerifiedPayment(deps: CaptureDeps, paymentId: string): Promise<CaptureOutcome> {
  try {
    return await deps.lock(`crypto-capture:${paymentId}`, async () => {
      const payment = await deps.load(paymentId)
      if (!payment) {
        return "not_due"
      }
      if (payment.captured_at) {
        return "already_captured"
      }
      if (!isCaptureDue(payment, deps.secret)) {
        return "not_due"
      }
      await deps.capture(paymentId)
      return "captured"
    })
  } catch (error) {
    // A lock wait timed out, whichever one: the capture lock (somebody else is capturing this payment) or the order
    // payment lock taken inside it (a refund or cancellation holds the order). Nothing was captured; retried next run.
    if (isLockTimeout(error)) {
      return "locked"
    }
    throw error
  }
}

/** Captures every due crypto payment in the selection. A failure is logged and alerted, and the payment is left for the next run. */
export async function sweepVerifiedCryptoCaptures(deps: CaptureDeps, options: SweepOptions): Promise<SweepSummary> {
  const summary: SweepSummary = {
    dry_run: options.dryRun === true,
    candidates: 0,
    due: 0,
    captured: 0,
    already_captured: 0,
    locked: 0,
    failed: 0,
  }
  if (!deps.secret) {
    return summary
  }
  const candidates = await deps.listCandidates({
    orderId: options.orderId ?? null,
    createdAfter: options.createdAfter ?? null,
    limit: options.limit,
  })
  summary.candidates = candidates.length
  const due = candidates.filter((c) => isCaptureDue(c, deps.secret))
  summary.due = due.length
  if (options.dryRun) {
    return summary
  }
  for (const candidate of due) {
    try {
      const outcome = await captureVerifiedPayment(deps, candidate.id)
      if (outcome === "captured") {
        summary.captured++
      } else if (outcome === "already_captured") {
        summary.already_captured++
      } else if (outcome === "locked") {
        summary.locked++
      }
    } catch (error) {
      summary.failed++
      const failure = error instanceof Error ? error : new Error(String(error))
      deps.log?.(`[crypto-capture] capture of payment ${candidate.id} failed, retried on the next run: ${failure.message}`)
      try {
        await deps.alertFailure(candidate, failure)
      } catch (alertError) {
        deps.log?.(`[crypto-capture] staff alert for payment ${candidate.id} could not be sent: ${(alertError as Error).message}`)
      }
    }
  }
  return summary
}
