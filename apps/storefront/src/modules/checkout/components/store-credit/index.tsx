"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"
import { useShell } from "@lib/context/shell-context"

import { useRouteRefresh } from "@lib/revalidation/route-refresh"

import { applyCartStoreCredit, getCartStoreCredit, removeCartStoreCredit, transferCart } from "@lib/bag/actions"
import { type CartStoreCredit } from "@lib/data/loyalty"
import { convertToLocale } from "@lib/util/money"
import { HttpTypes } from "@medusajs/types"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { Button, Input } from "@modules/common/components/ui"
import { useCallback, useEffect, useRef, useState, useTransition } from "react"
import { shouldClaimCart } from "./claim"

const money = (cents: number) =>
  convertToLocale({ amount: cents / 100, currency_code: "usd" })

const reasonText = (state: CartStoreCredit) => {
  switch (state.reason) {
    case "clawback":
      return "Store credit is paused until your next rewards cover a recent refund adjustment."
    case "below_minimum":
      return `Store credit can be used on orders of ${money(state.min_order_cents)} or more (before shipping).`
    case "nothing_payable":
      return "This order is too small to use store credit on."
    default:
      return null
  }
}

/**
 * "Use store credit" and the cash-back nudge, for the bag and the checkout summary. Everything shown comes from the
 * server (GET /store/carts/:id/store-credit); the amount typed here is only a request that the server clamps to what
 * the cart and the account allow. Renders nothing while the rewards programme is off.
 */
const StoreCreditControl = ({ cart }: {
  cart: Pick<HttpTypes.StoreCart, "id" | "total" | "item_subtotal" | "customer_id"> & { credit_line_total?: number }
}) => {
  const refreshRoute = useRouteRefresh()
  const { signedIn } = useShell()
  const claimTried = useRef<string | null>(null)
  const [state, setState] = useState<CartStoreCredit | null>(null)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [custom, setCustom] = useState(false)
  const [amount, setAmount] = useState("")
  const [pending, startTransition] = useTransition()

  // Reload when the cart's money moves (items, shipping, promotions, the credit itself).
  const signature = `${cart.id}:${cart.total}:${cart.credit_line_total ?? 0}:${cart.item_subtotal}`

  const requests = useRequestGeneration([signature])
  const load = useCallback(async () => {
    const current = requests.begin()
    try {
      let next = await getCartStoreCredit(cart.id)
      if (!current()) return
      if (
        next &&
        shouldClaimCart({
          signedIn,
          cartCustomerId: cart.customer_id,
          stateSignedIn: next.signed_in,
          alreadyTried: claimTried.current === cart.id,
        })
      ) {
        // Link the signed-in shopper's bag with the core transfer route (guarded by the crypto cart lock), then re-read.
        claimTried.current = cart.id
        await transferCart()
        if (!current()) return
        next = await getCartStoreCredit(cart.id)
        if (!current()) return
        refreshRoute()
      }
      setState(next)
      if (next?.cart_repaired) refreshRoute()
    } catch {
      // A lost action response is contained here; the shared cart guard still reconciles it.
      if (current()) setState(null)
    }
  }, [cart.id, cart.customer_id, signedIn, refreshRoute, requests])

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  const run = (action: () => ReturnType<typeof applyCartStoreCredit>, done: string) => {
    setMessage(null)
    const current = requests.begin()
    startTransition(async () => {
      try {
        const result = await action()
        if (!current()) return
        if (result.ok) {
          setState(result.state)
          setCustom(false)
          setAmount("")
          setMessage({ text: done, error: false })
          refreshRoute()
        } else {
          setMessage({ text: result.message, error: true })
        }
      } catch {
        if (!current()) return
        setMessage({ text: "We could not update your store credit. Please try again.", error: true })
      }
    })
  }

  if (!state || !state.enabled) {
    return null
  }

  const earn =
    state.earn_cents > 0 ? (
      <p
        className="text-small-regular text-ui-fg-subtle"
        data-testid="rewards-nudge"
      >
        {state.signed_in ? (
          <>
            You&apos;ll earn{" "}
            <strong className="text-ui-fg-base">{money(state.earn_cents)}</strong>{" "}
            in store credit ({Number(state.earn_rate_percent.toFixed(3))}%)
            once this order is paid.
          </>
        ) : (
          <>
            This order earns{" "}
            <strong className="text-ui-fg-base">{money(state.earn_cents)}</strong>{" "}
            in store credit once it is paid.{" "}
            <LocalizedClientLink
              href="/account"
              className="underline underline-offset-4"
            >
              Sign in
            </LocalizedClientLink>{" "}
            to collect it.
          </>
        )}
      </p>
    ) : null

  if (!state.signed_in) {
    return (
      <div className="flex flex-col gap-y-1 py-2" data-testid="store-credit">
        {earn}
      </div>
    )
  }

  const heldElsewhere = Math.max(0, state.balance_cents - state.available_cents - state.applied_cents)
  const note =
    !state.applied_cents && state.max_cents <= 0
      ? (reasonText(state) ??
        (heldElsewhere > 0 && state.available_cents <= 0
          ? "Your store credit is set aside on another cart. It frees up when that cart is placed or emptied, or after a day."
          : null))
      : null
  const hasCredit = state.balance_cents > 0

  return (
    <div
      className="rf-checkout-credit flex flex-col gap-y-3 py-2"
      data-testid="store-credit"
      aria-busy={pending}
    >
      {hasCredit && (
        <div className="flex flex-col gap-y-2">
          <span className="txt-medium font-semibold text-fg">Store credit</span>
          <span className="txt-small text-fg">{state.balance_cents.toLocaleString("en-US")} points · {money(state.balance_cents)} balance</span>
          {state.applied_cents > 0 ? (
            <div className="flex items-center justify-between gap-x-3">
              <span className="txt-medium text-ui-fg-base" data-testid="store-credit-applied" data-value={state.applied_cents}>
                Using {money(state.applied_cents)} of your {money(state.available_cents)} available
              </span>
              <button
                type="button"
                className="txt-medium underline underline-offset-4 hover:text-ui-fg-interactive-hover"
                onClick={() => run(() => removeCartStoreCredit(cart.id), "Store credit removed.")}
                disabled={pending}
                data-testid="store-credit-remove"
              >
                Remove
              </button>
            </div>
          ) : (
            <>
              <p className="text-small-regular text-ui-fg-subtle">
                You have {money(state.available_cents)} available.
                {state.max_cents > 0
                  ? ` Up to ${money(state.max_cents)} can go toward this order; shipping is still paid.`
                  : ""}
              </p>
              {state.max_cents > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => run(() => applyCartStoreCredit(cart.id, null), "Store credit applied.")}
                    disabled={pending}
                    data-testid="store-credit-use-all"
                    aria-label={`Use ${money(state.max_cents)} of store credit`}
                  >
                    Use {money(state.max_cents)}
                  </Button>
                  {!custom && (
                    <button
                      type="button"
                      className="txt-medium underline underline-offset-4 hover:text-ui-fg-interactive-hover"
                      onClick={() => setCustom(true)}
                      aria-expanded={custom}
                      data-testid="store-credit-custom-toggle"
                    >
                      Use a different amount
                    </button>
                  )}
                </div>
              )}
              {custom && state.max_cents > 0 && (
                <form
                  className="flex w-full items-end gap-x-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const cents = Math.round(Number(amount) * 100)
                    if (!Number.isFinite(cents) || cents <= 0) {
                      setMessage({ text: "Enter an amount in dollars, for example 10.00.", error: true })
                      return
                    }
                    run(() => applyCartStoreCredit(cart.id, cents), "Store credit applied.")
                  }}
                >
                  <Input
                    className="size-full"
                    type="number"
                    inputMode="decimal"
                    min="0.01"
                    step="0.01"
                    max={(state.max_cents / 100).toFixed(2)}
                    aria-label="Amount of store credit to use, in dollars"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    data-testid="store-credit-amount"
                  />
                  <Button type="submit" variant="secondary" disabled={pending} data-testid="store-credit-apply">
                    Apply
                  </Button>
                </form>
              )}
            </>
          )}
          {note && <p className="text-small-regular text-ui-fg-subtle">{note}</p>}
        </div>
      )}
      {earn}
      {message && (
        <p
          className={message.error ? "text-danger text-small-regular" : "text-small-regular text-ui-fg-subtle"}
          role={message.error ? "alert" : "status"}
          data-testid="store-credit-message"
        >
          {message.text}
        </p>
      )}
    </div>
  )
}

export default StoreCreditControl
