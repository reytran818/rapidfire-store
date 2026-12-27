"use client"

import { track } from "@lib/tracking/track"
import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { type BackInStockOutcome, requestBackInStock } from "@lib/data/stock-alerts"
import { clx } from "@modules/common/components/ui"
import { useEffect, useState } from "react"
import { COMPACT_REQUEST_CLASS, REQUEST_LABEL } from "./idle"

const MESSAGES: Record<Exclude<BackInStockOutcome, "need_email">, string> = {
  active: "Saved. We will email you once when this size is back in stock.",
  already_active: "You are already on the list for this size. We will email you once when it is back.",
  confirmation_sent: "Check your inbox and press the link to confirm. Nothing is saved until you do.",
  confirmation_pending: "We already sent a confirmation to this address. Press the link in that email to confirm.",
  in_stock: "This size is back in stock. Refresh to see buying options.",
  unavailable: "Alerts unavailable for this size. Check the product page for updates.",
  not_sent: "We couldn’t send the link. Refresh to request it again.",
  alerts_off: "Stock alerts are turned off for your account. Turn them on in your email preferences, then ask again.",
  throttled: "Too many requests. Wait before requesting another alert.",
  error: "We couldn’t confirm your alert. Refresh to check this size again.",
}

/**
 * "Email me when it's back" under a sold-out size. One tap for a signed-in customer (a confirmation link is still emailed); a guest is asked for an address
 * (asked once, when the first tap has no account to use). The request is a notice the shopper asked for: one email
 * when the size is buyable again, and the request then closes.
 */
export default function BackInStockButton({
  variantId,
  sizeLabel,
  compact,
}: {
  variantId: string
  sizeLabel: string
  /** The product card's form: a 44 px button that matches ./idle.tsx. */
  compact?: boolean
}) {
  const [state, setState] = useState<"idle" | "asking" | "done">("idle")
  const [email, setEmail] = useState("")
  const [message, setMessage] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const [pending, setPending] = useState(false)

  const requests = useRequestGeneration([variantId])
  useEffect(() => { setPending(false) }, [variantId])
  const send = async (address: string | null) => {
    const current = requests.begin()
    setPending(true)
    try {
      const out = await requestBackInStock(variantId, address)
      if (!current()) return
      if (out.outcome === "need_email") {
        setState("asking")
        setFailed(false)
        setMessage("Enter your email address and we will send one confirmation link.")
        return
      }
      setMessage(MESSAGES[out.outcome])
      if (out.outcome === "confirmation_sent" || out.outcome === "active") track({ type: "lead", kind: "stock_alert" })
      setFailed(!["active", "already_active", "confirmation_sent", "confirmation_pending", "in_stock"].includes(out.outcome))
      setState("done")
    } catch {
      if (!current()) return
      setMessage(MESSAGES.error)
      setFailed(true)
      setState("done")
    } finally {
      if (current()) setPending(false)
    }
  }

  if (state === "done") {
    return (
      <p
        role={failed ? "alert" : "status"}
        className={clx("text-small-regular", failed && "text-danger")}
        data-testid="back-in-stock-message"
      >
        {message}
      </p>
    )
  }

  if (state === "asking") {
    return (
      <form
        className="flex flex-col gap-2"
        data-testid="back-in-stock-form"
        onSubmit={(event) => {
          event.preventDefault()
          void send(email)
        }}
      >
        <label htmlFor={`back-in-stock-email-${variantId}`} className="text-small-regular">
          Email for {sizeLabel}
        </label>
        <input
          id={`back-in-stock-email-${variantId}`}
          type="email"
          name="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="min-h-11 rounded-btn border border-hairline-strong bg-panel-sunken px-3 py-2 text-body text-fg"
        />
        <button type="submit" disabled={pending} className="min-h-11 rounded-btn border border-hairline-strong bg-action px-4 py-2 text-action-fg" data-testid="back-in-stock-submit">
          {pending ? "Saving..." : "Send confirmation"}
        </button>
        {message && <p className="text-small-regular">{message}</p>}
      </form>
    )
  }

  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => void send(null)}
      data-testid="back-in-stock-button"
      className={
        compact
          ? `${COMPACT_REQUEST_CLASS} hover:bg-panel-raised`
          : "flex w-full items-center rounded-btn border border-hairline-strong bg-panel px-[30px] py-3 text-left font-display text-body font-bold text-fg hover:bg-panel-raised"
      }
    >
      {pending ? "Saving..." : REQUEST_LABEL}
    </button>
  )
}
