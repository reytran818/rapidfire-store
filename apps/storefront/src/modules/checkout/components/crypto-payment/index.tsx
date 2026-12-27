"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { useRouteRefresh } from "@lib/revalidation/route-refresh"

import { HttpTypes } from "@medusajs/types"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { Badge, Button, Heading, Input, Text, clx } from "@modules/common/components/ui"
import { QRCodeSVG } from "qrcode.react"
import { useCallback, useEffect, useRef, useState } from "react"
import { getOptions, getSession, selectOption, submitTx } from "./api"
import { CryptoOption, CryptoSessionData, SubmitState } from "./types"

// Plain-language messages for each rejection, with what to do next. Internal
// session fields (completion state and the like) are never shown.
const REJECTION_MESSAGES: Record<string, string> = {
  amount_mismatch:
    "The amount sent does not exactly match the amount quoted for this order, so we could not match it automatically.",
  before_quote:
    "This transaction was made before this payment was quoted, so it cannot pay for this order.",
  after_expiry:
    "This transaction was mined after the quote expired.",
  wrong_recipient:
    "The token or payment address didn’t match this quote. Check the address and network.",
  tx_failed:
    "This transaction failed on the network, so no payment was received.",
}

const SUPPORT_CODES = new Set(["amount_mismatch", "before_quote", "after_expiry"])

type CryptoPaymentProps = {
  cart: HttpTypes.StoreCart
  hasContact?: boolean
  paymentSession: HttpTypes.StorePaymentSession
}

type Notice = { tone: "info" | "error" | "success"; text: string } | null

const POLL_MS = 15_000

const formatCountdown = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

const formatUsd = (cents: string) => {
  const value = Number(cents) / 100
  return Number.isFinite(value) ? `$${value.toFixed(2)}` : ""
}

const FAILURE_STATES: SubmitState[] = [
  "rejected",
  "duplicate",
  "expired",
  "invalid",
  "already_verified",
  "unavailable",
]

/** Shows the amount with the per-quote dust digits (the tail) emphasised. */
const AmountWithDust = ({ amount, dust }: { amount: string; dust?: string }) => {
  const digits = dust ? dust.replace(/^0*\.?0*/, "") : ""
  if (digits && amount.endsWith(digits)) {
    return (
      <>
        {amount.slice(0, amount.length - digits.length)}
        <span className="underline decoration-2 underline-offset-4">{digits}</span>
      </>
    )
  }
  return <>{amount}</>
}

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
      data-testid={`crypto-copy-${label.replace(/\s+/g, "-").toLowerCase()}`}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  )
}

export const CryptoPayment = ({ cart, paymentSession, hasContact }: CryptoPaymentProps) => {
  const refreshRoute = useRouteRefresh()
  const [data, setData] = useState<CryptoSessionData>(
    paymentSession.data as unknown as CryptoSessionData
  )
  const [options, setOptions] = useState<CryptoOption[]>([])
  const [txHash, setTxHash] = useState(data.tx?.hash ?? "")
  const [busy, setBusy] = useState<"submit" | "quote" | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [qrMode, setQrMode] = useState<"request" | "address">("request")
  const [now, setNow] = useState<number | null>(null)
  // Hash the backend could not find on-chain yet; retried automatically.
  const [retryHash, setRetryHash] = useState<string | null>(null)
  const busyRef = useRef<(() => boolean) | null>(null)

  const sessionId = paymentSession.id
  const requests = useRequestGeneration([sessionId])
  const optionRequests = useRequestGeneration()
  useEffect(() => {
    busyRef.current = null
    setBusy(null)
  }, [sessionId])
  const confirmed = data.tx?.status === "confirmed" && Boolean(data.verification)
  const tracking = Boolean(data.tx) && !confirmed
  const expiresAt = Date.parse(data.expires_at)
  const remaining = now === null ? null : expiresAt - now
  const expired = remaining !== null && remaining <= 0 && !data.tx
  const locked = Boolean(data.tx)

  // Tick the countdown once a second (client only, avoids hydration drift).
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    const current = optionRequests.begin()
    getOptions().then((result) => {
      if (current() && result.ok && result.body) {
        setOptions(result.body.options)
      }
    })
    return () => {
      optionRequests.invalidate()
    }
  }, [optionRequests])

  const apply = useCallback(
    (
      state: SubmitState,
      message: string | undefined,
      next: CryptoSessionData,
      code?: string,
      hash?: string
    ) => {
      setData(next)
      setRetryHash(state === "awaiting" ? (next.tx?.hash ?? null) : null)
      if (state === "confirmed") {
        setNotice({ tone: "success", text: "Payment verified. You can place your order." })
        refreshRoute()
      } else if (state === "pending_confirmation") {
        setNotice({
          tone: "info",
          text: `Transaction found. Waiting for confirmations (${next.tx?.confirmations ?? 0} of ${next.required_confirmations}).`,
        })
      } else if (state === "awaiting") {
        setNotice({
          tone: "info",
          text: message ?? "Transaction not found on-chain yet. We will keep checking.",
        })
      } else if (FAILURE_STATES.includes(state)) {
        const known = code ? REJECTION_MESSAGES[code] : undefined
        const base = known
          ? `${known} ${hasContact ? "Contact us with your transaction hash." : "Keep your transaction hash."}`
          : message ?? "The payment could not be verified."
        setNotice({
          tone: "error",
          text:
            code && SUPPORT_CODES.has(code) && hash
              ? `${base} Transaction hash: ${hash}`
              : base,
        })
      }
    },
    [refreshRoute, hasContact]
  )

  const verify = useCallback(
    async (hash: string, quiet = false) => {
      if (busyRef.current) {
        return
      }
      const current = requests.begin()
      busyRef.current = current
      setBusy("submit")
      if (!quiet) {
        setNotice(null)
      }
      try {
        const result = await submitTx(sessionId, data.chain, hash.trim())
        if (!current()) return

        if (result.status === 429) {
          if (!quiet) {
            setNotice({ tone: "info", text: "Please wait a few seconds before checking again." })
          }
          return
        }
        if (result.body?.state && result.body.payment_session) {
          apply(
            result.body.state,
            result.body.message,
            result.body.payment_session.data,
            result.body.code,
            hash.trim()
          )
          return
        }
        if (!quiet) {
          setNotice({ tone: "error", text: result.message ?? "Verification failed. Please try again." })
        }
      } finally {
        // Release this operation even if its reply became obsolete. A replaced
        // session may already own the lock, so never release another operation.
        if (busyRef.current === current) busyRef.current = null
        if (current()) setBusy(null)
      }
    },
    [apply, data.chain, sessionId, requests]
  )

  // Keep checking a submitted transaction until it has enough confirmations.
  const pollHash = tracking ? data.tx?.hash : retryHash
  useEffect(() => {
    if (!pollHash || confirmed) {
      return
    }
    const timer = setInterval(() => verify(pollHash, true), POLL_MS)
    return () => clearInterval(timer)
  }, [pollHash, confirmed, verify])

  // Reflect server state (e.g. verified in another tab) on first load.
  useEffect(() => {
    const current = requests.begin()
    getSession(sessionId).then((result) => {
      if (current() && result.ok && result.body) {
        setData(result.body.payment_session.data)
      }
    })
    return () => {
      requests.invalidate()
    }
  }, [sessionId, requests])

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    const hash = txHash.trim()
    if (!hash) {
      return
    }
    await verify(hash)
  }

  const requote = async (choice?: { chain: string; token: string }) => {
    if (busyRef.current) return
    const current = requests.begin()
    busyRef.current = current
    setBusy("quote")
    setNotice(null)
    setRetryHash(null)
    try {
      const result = await selectOption(sessionId, choice)
      if (!current()) return
      if (result.ok && result.body) {
        setData(result.body.payment_session.data)
        refreshRoute()
      } else {
        setNotice({ tone: "error", text: result.message ?? "Could not update the quote." })
      }
    } finally {
      if (busyRef.current === current) busyRef.current = null
      if (current()) setBusy(null)
    }
  }

  const qrValue = qrMode === "request" ? data.payment_uri : data.address
  const usdTotal = formatUsd(data.amount_usd_cents) || `$${(cart.total ?? 0).toFixed(2)}`

  return (
    <div
      className="rf-payment-instructions flex min-w-0 flex-col gap-y-5 rounded-panel border border-hairline bg-panel p-5 text-fg"
      data-testid="crypto-payment"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level="h3" className="text-fg">
          Pay with crypto
        </Heading>
        {confirmed ? (
          <Badge color="green">Verified</Badge>
        ) : tracking ? (
          <Badge color="blue">Confirming</Badge>
        ) : expired ? (
          <Badge color="red">Quote expired</Badge>
        ) : (
          <Badge color="grey">Awaiting payment</Badge>
        )}
      </div>

      {options.length > 1 && !locked && (
        <div className="flex flex-col gap-y-2" data-testid="crypto-options">
          <Text className="text-small-regular text-fg-muted">Network and token</Text>
          <div className="flex flex-wrap gap-2">
            {options.map((option) => {
              const selected = option.chain === data.chain && option.token === data.token
              return (
                <button
                  key={`${option.chain}:${option.token}`}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => !selected && requote({ chain: option.chain, token: option.token })}
                  aria-pressed={selected}
                  className={clx(
                    "min-h-11 rounded-btn border px-3 py-1.5 text-sm font-medium disabled:opacity-50",
                    selected
                      ? "border-hairline-strong bg-fg text-canvas"
                      : "border-hairline-strong bg-panel text-fg hover:border-hairline-strong"
                  )}
                >
                  {option.symbol} on {option.chain_label}
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-y-1">
        <Text className="text-small-regular text-fg-muted">{expired ? "Expired quote" : "Send exactly"}</Text>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-2xl font-semibold" data-testid="crypto-amount">
            <AmountWithDust
              amount={data.amount_display}
              dust={data.dust_display}
            />{" "}
            {data.symbol}
          </span>
          <CopyButton value={data.amount_display} label="amount" />
        </div>
        <Text className="text-small-regular text-fg-muted">
          on {options.find((o) => o.chain === data.chain)?.chain_label ?? data.chain} ({usdTotal} order total)
        </Text>
        <Text className="text-small-regular font-semibold text-fg" data-testid="crypto-exact-note">
          {expired
            ? "Don’t send payment for this quote."
            : "Send exactly this amount, including every digit. A different amount won’t match your order."}
        </Text>
      </div>

      {data.payment_notes && data.payment_notes.length > 0 && (
        <div
          className="rounded-btn border border-hairline-strong bg-panel px-3 py-3 text-sm"
          data-testid="crypto-payment-notes"
        >
          <p className="font-bold">Before you send</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-fg-muted">
            {data.payment_notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col items-center gap-4 desktop:flex-row desktop:items-start">
        <div className="shrink-0 rounded-btn bg-white p-3" data-testid="crypto-qr">
          <QRCodeSVG value={qrValue} size={168} level="M" title="Payment QR code" />
        </div>
        <div className="flex w-full min-w-0 flex-col gap-y-3">
          <div className="flex flex-col gap-y-1">
            <Text className="text-small-regular text-fg-muted">{expired ? "Quoted address" : "To this address"}</Text>
            <div className="flex items-start gap-2">
              <code
                className="min-w-0 flex-1 break-all rounded-btn border border-hairline-strong bg-panel-sunken px-3 py-2 font-mono text-sm"
                data-testid="crypto-address"
              >
                {data.address}
              </code>
              <CopyButton value={data.address} label="address" />
            </div>
          </div>
          {data.contract_address && (
            <Text className="break-all text-small-regular text-fg-muted">
              {data.symbol} contract: <span className="font-mono">{data.contract_address}</span>
            </Text>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              size="small"
              variant={qrMode === "request" ? "primary" : "secondary"}
              onClick={() => setQrMode("request")}
            >
              QR with amount
            </Button>
            <Button
              type="button"
              size="small"
              variant={qrMode === "address" ? "primary" : "secondary"}
              onClick={() => setQrMode("address")}
            >
              QR address only
            </Button>
          </div>
          <Text className="text-small-regular text-fg-muted">
            {expired
              ? "Don’t use this QR code or address for a new payment."
              : `Send only ${data.symbol} on this network. Anything else sent to this address can’t be recovered.`}
          </Text>
        </div>
      </div>

      <div className="flex items-center justify-between rounded-btn border border-hairline bg-panel px-3 py-2 text-sm">
        <span className="text-fg-muted">
          {locked ? "Quote locked while your transaction is checked" : expired ? "Quote status" : "Quote valid for"}
        </span>
        {!locked && (
          <span
            className={clx("font-mono", expired ? "text-danger" : "text-fg")}
            data-testid="crypto-countdown"
            aria-live="off"
          >
            {remaining === null ? "--:--" : expired ? "expired" : formatCountdown(remaining)}
          </span>
        )}
      </div>

      {expired && (
        <Button
          type="button"
          variant="secondary"
          onClick={() => requote()}
          isLoading={busy === "quote"}
          disabled={busy !== null}
          data-testid="crypto-refresh-quote"
        >
          Get new quote
        </Button>
      )}

      {!confirmed && (
        <form onSubmit={onSubmit} className="flex flex-col gap-y-3" data-testid="crypto-tx-form">
          <Input
            label="Transaction hash"
            name="tx_hash"
            value={txHash}
            onChange={(event) => setTxHash(event.target.value)}
            placeholder={data.chain === "bitcoin" ? "Paste the transaction ID" : "0x..."}
            autoComplete="off"
            spellCheck={false}
            disabled={busy !== null || expired}
            className="font-mono"
            data-testid="crypto-tx-input"
          />
          <Text className="text-small-regular text-fg-muted">
            {expired ? (
              <>
                Already sent payment? Don’t send more.{" "}
                {hasContact ? (
                  <><LocalizedClientLink href="/help#contact" className="underline">Contact us</LocalizedClientLink> with your transaction hash.</>
                ) : "Keep your transaction hash."}
                {" "}Haven’t paid? Get a new quote.
              </>
            ) : "After paying, paste the transaction hash from your wallet. Select Verify payment."}
          </Text>
          <Button
            type="submit"
            isLoading={busy === "submit"}
            disabled={busy !== null || !txHash.trim() || expired}
            data-testid="crypto-verify-button"
          >
            Verify payment
          </Button>
        </form>
      )}

      {data.tx && (
        <div className="flex flex-col gap-y-1 rounded-btn border border-hairline bg-panel px-3 py-2 text-sm" data-testid="crypto-tx-status">
          <span className="text-fg-muted">
            {confirmed
              ? "Confirmed"
              : `Confirmations ${data.tx.confirmations} of ${data.tx.required}`}
          </span>
          <a
            href={`${data.explorer_tx_url}${data.tx.hash}`}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all font-mono text-fg underline underline-offset-2"
          >
            {data.tx.hash}
          </a>
        </div>
      )}

      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className={clx(
            "rounded-btn border px-3 py-2 text-sm",
            notice.tone === "error" && "border-hairline-strong bg-danger/10 text-danger",
            notice.tone === "success" && "border-hairline-strong bg-action/15 text-fg",
            notice.tone === "info" && "border-hairline-strong bg-panel text-fg"
          )}
          data-testid="crypto-notice"
        >
          {notice.text}
        </div>
      )}
    </div>
  )
}

export default CryptoPayment
