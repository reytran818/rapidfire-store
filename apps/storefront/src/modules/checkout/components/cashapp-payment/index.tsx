"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { HttpTypes } from "@medusajs/types"
import { Button, Heading, Input, Text, clx } from "@modules/common/components/ui"
import { QRCodeSVG } from "qrcode.react"
import { FormEvent, useCallback, useEffect, useRef, useState } from "react"
import { getCashAppOrder, reportCashAppPaid } from "./api"
import { CashAppOrderView, CashAppSessionData } from "./types"
import { formatPayBy, formatUsd } from "./utils"

export { isCashApp } from "./utils"
export type { CashAppOrderView, CashAppSessionData } from "./types"

// Cash App is a manual rail: the customer sends the exact amount to the
// store's $cashtag with the reference in the note, and staff confirm it.
// Nothing on this page marks an order paid.

const CopyButton = ({ value, label }: { value: string; label: string }) => {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard can be blocked; the value stays selectable on screen.
    }
  }
  return (
    <Button
      type="button"
      variant="secondary"
      size="small"
      onClick={copy}
      aria-label={`Copy ${label}`}
      data-testid={`cashapp-copy-${label.replace(/\s+/g, "-").toLowerCase()}`}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  )
}

const Field = ({
  step,
  label,
  value,
  display,
  copyLabel,
}: {
  step: number
  label: string
  value: string
  display?: string
  copyLabel: string
}) => (
  <li className="flex items-center justify-between gap-3 rounded-btn border border-hairline bg-panel px-3 py-2">
    <div className="flex min-w-0 items-start gap-3">
      <span
        aria-hidden
        className="mt-0.5 flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-chip bg-panel-raised text-xs font-bold text-fg"
      >
        {step}
      </span>
      <div className="min-w-0">
        <span className="block text-xs uppercase tracking-[0.15em] text-fg-muted">{label}</span>
        <span className="block break-all font-mono text-base font-bold text-fg">{display ?? value}</span>
      </div>
    </div>
    <CopyButton value={value} label={copyLabel} />
  </li>
)

type InstructionsProps = {
  cashtag: string
  amount: string
  reference: string
  payUrl: string
  recipientName?: string | null
  payBy?: string | null
  mode: "checkout" | "order"
}

/** The three things to do in Cash App, with copy buttons, an app link and a QR code. */
export const CashAppInstructions = ({
  cashtag,
  amount,
  reference,
  payUrl,
  recipientName,
  payBy,
  mode,
}: InstructionsProps) => {
  const payByLabel = formatPayBy(payBy)
  return (
    <div className="rf-payment-instructions flex min-w-0 flex-col gap-y-4" data-testid="cashapp-instructions">
      {mode === "checkout" && (
        <Text className="text-small-regular text-fg">
          Place your order first, then send the payment in Cash App. We confirm every payment by hand and ship
          once it arrives.
        </Text>
      )}
      <ol className="flex flex-col gap-y-2" aria-label="How to pay with Cash App">
        <Field
          step={1}
          label={recipientName ? `Send to (${recipientName})` : "Send to"}
          value={`$${cashtag}`}
          copyLabel="cashtag"
        />
        <Field step={2} label="Exact amount" value={amount} display={formatUsd(amount)} copyLabel="amount" />
        <Field step={3} label="Type this in the note" value={reference} copyLabel="reference" />
      </ol>
      <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
        <div className="rounded-panel bg-white p-3" aria-hidden>
          <QRCodeSVG value={payUrl} size={148} level="M" />
        </div>
        <div className="flex flex-col gap-y-2 text-center sm:text-left">
          <a
            href={payUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-btn-lg items-center justify-center rounded-btn bg-action px-6 text-base font-bold text-action-fg hover:bg-action-hover"
            data-testid="cashapp-open-link"
          >
            Open Cash App
          </a>
          <Text className="text-small-regular text-fg-muted">
            On a computer, scan the code with your phone. Cash App fills in the cashtag and amount; add the note
            yourself.
          </Text>
          {payByLabel && (
            <Text className="text-small-regular text-fg-muted">
              {mode === "checkout" ? "After you order, pay" : "Please pay"} by {payByLabel}. Unpaid orders are
              canceled after that.
            </Text>
          )}
        </div>
      </div>
      <Text className="text-small-regular text-fg-muted">
        Send the exact amount in one payment and include the note, so we can match it to your order.
      </Text>
    </div>
  )
}

type CheckoutProps = {
  paymentSession: HttpTypes.StorePaymentSession
}

/** Checkout step: shown when the customer picks Cash App, before placing the order. */
export const CashAppPayment = ({ paymentSession }: CheckoutProps) => {
  const data = paymentSession.data as unknown as Partial<CashAppSessionData>
  if (!data?.cashtag || !data.reference || !data.amount || !data.pay_url) {
    return (
      <Text className="text-small-regular text-danger" role="alert">
        Cash App is not available right now. Please choose another payment method.
      </Text>
    )
  }
  return (
    <CashAppInstructions
      mode="checkout"
      cashtag={data.cashtag}
      amount={data.amount}
      reference={data.reference}
      payUrl={data.pay_url}
      recipientName={data.recipient_name}
      payBy={data.expires_at}
    />
  )
}

const POLL_MS = 60_000
// A failed first read (slow or busy backend) is tried again this often until the instructions arrive,
// at most RETRY_LIMIT times in a row (one minute). After that the block says so and Try again starts over.
const RETRY_MS = 5_000
const RETRY_LIMIT = 12
// Every read of the order gives up after this long: it is aborted and counts as a failed read (status 0), so one
// request that never answers can never block Try again, the retry timer or the poll.
const READ_DEADLINE_MS = 10_000

type OrderRead = Awaited<ReturnType<typeof getCashAppOrder>>
const failedRead = (): OrderRead => ({ ok: false, status: 0, body: null })

/** Reads the order, settling no later than the deadline or the moment `controller` is aborted. */
function readWithDeadline(orderId: string, controller: AbortController): Promise<OrderRead> {
  return new Promise<OrderRead>((resolve) => {
    const timer = setTimeout(() => controller.abort(), READ_DEADLINE_MS)
    const settle = (result: OrderRead) => {
      clearTimeout(timer)
      controller.signal.removeEventListener("abort", onAbort)
      resolve(result)
    }
    const onAbort = () => settle(failedRead())
    controller.signal.addEventListener("abort", onAbort)
    getCashAppOrder(orderId, controller.signal).then(settle, () => settle(failedRead()))
  })
}

type OrderProps = {
  orderId: string
  /** Optional server-fetched view to render without a loading state. */
  initial?: CashAppOrderView | null
}

/**
 * Order confirmation / order page: the same instructions, the status, and an
 * optional "I've paid" form. Renders nothing when the order is not Cash App.
 */
export const CashAppOrderPayment = ({ orderId, initial }: OrderProps) => {
  const [view, setView] = useState<CashAppOrderView | null>(initial ?? null)
  const [loaded, setLoaded] = useState(Boolean(initial))
  const [failed, setFailed] = useState(false)
  // Failed reads in a row since the last success or Try again; each one schedules the next automatic retry.
  const [failures, setFailures] = useState(0)
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: "error" | "success"; text: string } | null>(null)

  const requests = useRequestGeneration([orderId])
  const reporting = useRef(false)
  // The read in flight, if any: Try again, the retry timer and the poll never start a second one beside it.
  // Each read owns its own token, so an earlier order's read finishing late never clears the current order's mark.
  // The token carries the read's abort controller: unmount and an order change abort it.
  const inFlight = useRef<{ controller: AbortController } | null>(null)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    reporting.current = false
    setBusy(false)
    inFlight.current = null
    setLoading(false)
    // Another order: never keep the previous order's instructions or its retry state.
    setView(initial ?? null)
    setLoaded(Boolean(initial))
    setFailed(false)
    setFailures(0)
    return () => {
      // Unmount or another order: a read still running belongs to the old order; stop it and let it block nothing.
      inFlight.current?.controller.abort()
      inFlight.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId])
  const refresh = useCallback(async () => {
    if (reporting.current || inFlight.current) return
    const current = requests.begin()
    const token = { controller: new AbortController() }
    inFlight.current = token
    setLoading(true)
    let result: OrderRead
    try {
      result = await readWithDeadline(orderId, token.controller)
    } catch {
      result = failedRead()
    } finally {
      if (inFlight.current === token) {
        inFlight.current = null
        setLoading(false)
      }
    }
    if (!current()) return
    if (result.ok && result.body) {
      setView(result.body.cashapp)
      setFailed(false)
      setFailures(0)
    } else if (result.status === 404) {
      setView(null)
      setFailed(false)
      setFailures(0)
    } else {
      setFailed(true)
      setFailures((n) => n + 1)
    }
    setLoaded(true)
  }, [orderId, requests])

  useEffect(() => {
    refresh()
  }, [refresh])

  // No instructions yet because the read failed: keep trying (the poll below only runs once a view exists).
  // Every failure changes `failures`, so each one schedules the next retry, up to RETRY_LIMIT in a row.
  useEffect(() => {
    if (!failed || view || failures === 0 || failures > RETRY_LIMIT) return
    const timer = setTimeout(refresh, RETRY_MS)
    return () => clearTimeout(timer)
  }, [failed, view, failures, refresh])

  const retryNow = () => {
    if (inFlight.current) return
    setFailures(0)
    void refresh()
  }
  const gaveUp = failed && failures > RETRY_LIMIT

  useEffect(() => {
    if (view?.status !== "awaiting_payment") return
    const timer = setInterval(refresh, POLL_MS)
    return () => clearInterval(timer)
  }, [view?.status, refresh])

  const onReport = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !name.trim()) return
    const current = requests.begin()
    reporting.current = true
    setBusy(true)
    setNotice(null)
    const result = await reportCashAppPaid(orderId, name.trim())
    if (!current()) return
    reporting.current = false
    setBusy(false)
    if (result.ok && result.body?.cashapp) {
      setView(result.body.cashapp)
      setNotice({ tone: "success", text: "Thanks. We'll match your payment and confirm it shortly." })
    } else {
      setNotice({ tone: "error", text: result.message ?? "We could not save that. Please try again." })
    }
  }

  if (!view) {
    // Loaded and not a Cash App order (404): nothing. Still loading, or the read failed: hold the place and say so.
    if (loaded && !failed) return null
    return (
      <section
        className="rf-cashapp-order-payment flex flex-col gap-y-2 rounded-panel border border-hairline bg-panel-raised p-4"
        aria-labelledby="cashapp-heading"
        data-testid="cashapp-order-loading"
      >
        <Heading level="h2" id="cashapp-heading" className="text-lg">
          Pay with Cash App
        </Heading>
        <Text role="status" className="text-fg">
          {gaveUp
            ? "We could not load the payment instructions. Check your connection, then select Try again."
            : failed
              ? "We could not load the payment instructions yet. Trying again..."
              : "Loading the Cash App payment instructions..."}
        </Text>
        {failed && (
          <Button
            type="button"
            variant="secondary"
            onClick={retryNow}
            aria-busy={loading || undefined}
            aria-disabled={loading || undefined}
            className="min-h-11 self-start aria-disabled:cursor-progress"
          >
            Try again
          </Button>
        )}
      </section>
    )
  }

  return (
    <section
      className="rf-cashapp-order-payment flex flex-col gap-y-4 rounded-panel border border-hairline bg-panel-raised p-4"
      aria-labelledby="cashapp-heading"
      data-testid="cashapp-order-payment"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level="h2" id="cashapp-heading" className="text-lg">
          Pay with Cash App
        </Heading>
        <span
          role="status"
          className={clx(
            "rounded-chip px-3 py-1 text-xs font-bold",
            view.status === "awaiting_payment" && "bg-panel text-fg border border-hairline-strong",
            view.status === "paid" && "bg-action text-action-fg",
            view.status === "canceled" && "bg-danger/10 text-danger"
          )}
          data-testid="cashapp-status"
        >
          {view.status === "awaiting_payment"
            ? "Waiting for payment"
            : view.status === "paid"
              ? "Payment confirmed"
              : "Canceled"}
        </span>
      </div>

      {view.status === "paid" && (
        <Text className="text-fg">We received your Cash App payment. Your order is being prepared.</Text>
      )}

      {view.status === "canceled" && (
        <Text className="text-fg">
          This order was canceled. If you already sent a Cash App payment for it, contact us with your reference{" "}
          <span className="font-mono font-bold">{view.reference}</span> and we will sort it out.
        </Text>
      )}

      {view.status === "awaiting_payment" && view.cashtag && view.reference && view.pay_url && (
        <>
          <CashAppInstructions
            mode="order"
            cashtag={view.cashtag}
            amount={view.amount}
            reference={view.reference}
            payUrl={view.pay_url}
            recipientName={view.recipient_name}
            payBy={view.pay_by}
          />
          <Text className="text-fg" data-testid="cashapp-confirm-note">
            We&apos;ll confirm your payment shortly. This page updates when we do.
          </Text>
          {view.reported ? (
            <Text className="text-small-regular text-fg-muted">
              You told us you paid. We&apos;ll confirm as soon as we match it.
            </Text>
          ) : (
            <form onSubmit={onReport} className="flex flex-col gap-y-2" data-testid="cashapp-report-form">
              <Input
                label="Already paid? Your Cash App name or $cashtag (optional)"
                name="cashapp_name"
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
                placeholder="$yourcashtag"
                autoComplete="off"
              />
              <Button type="submit" variant="secondary" isLoading={busy} disabled={!name.trim()}>
                I&apos;ve paid
              </Button>
            </form>
          )}
        </>
      )}

      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className={clx(
            "rounded-panel border px-3 py-2 text-sm",
            notice.tone === "error" && "border-hairline-strong bg-danger/10 text-danger",
            notice.tone === "success" && "border-hairline-strong bg-action/15 text-fg"
          )}
        >
          {notice.text}
        </div>
      )}
    </section>
  )
}

export default CashAppPayment
