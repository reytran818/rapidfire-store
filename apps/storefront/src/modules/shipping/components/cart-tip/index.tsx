"use client"

import { useEffect, useRef, useState } from "react"

import { getCartTip } from "@lib/data/cart-tip"
import { useOptionalBag } from "@lib/context/bag-context"
import { cartLinesKey, tipIsCurrent, tipSentence, type CartTip } from "@lib/util/cart-tip"

type Cart = { id?: string; total?: number | null; items?: { variant_id?: string | null; quantity?: number | null; }[] | null }

const dismissedKey = (cartId: string) => `rf-cart-tip-dismissed:${cartId}`
const wasDismissed = (cartId: string) => {
  try {
    return window.sessionStorage.getItem(dismissedKey(cartId)) === "1"
  } catch {
    return false
  }
}

// How far below a tier a tip is possible (the backend's `reach_cents`), remembered for the visit. It decides two things:
// whether the slot is held while an answer is on its way, and whether to ask at all. With a reach of 0, or a gap above
// it, no tip can exist, so nothing is asked and nothing is held; it is asked again at least once a minute so a staff
// change or a new product shows up. Before the first answer nothing is known, so nothing is held and the first change asks.
export const REACH_RECHECK_MS = 60_000
export const ASK_PAUSE_MS = 350
type Memory = { reach: number | null; askedAt: number }
let memory: Memory = { reach: null, askedAt: 0 }
// The height the tip last had on screen, so the held slot is as tall as the tip it stands in for (a phone wraps the
// sentence to several lines; a fixed minimum was 69 px too short at 375 px and the lines below jumped).
let tipHeight = 0
export const resetCartTipMemory = () => {
  memory = { reach: null, askedAt: 0 }
  tipHeight = 0
}

const withinReach = (gapCents: number | null | undefined, reach: number | null) =>
  reach !== null && reach > 0 && (gapCents == null || gapCents <= reach)

/**
 * The honest cart tip, under the shipping progress: one small in-stock addition that lowers shipping, with the true
 * change of the total. The backend prices it; this shows it only while it still matches the cart on screen.
 *
 * Layout: a slot is held only while a new answer is on its way after a quantity change AND the last answer for this cart
 * was a tip AND a tip is still possible at this distance (reach). The held slot has the height of the tip and carries no
 * old numbers and no button, so a stale tip can never be pressed. A cart that never showed a tip holds nothing: a tip
 * that appears for the first time opens softly (instantly with reduced motion). In the bag sheet and on the phone cart
 * page the Checkout button sits in a fixed bar and does not move either way; never rendered in the checkout.
 */
export default function CartTipSlot({ cart, gapCents }: { cart: Cart; gapCents?: number | null }) {
  const bag = useOptionalBag()
  const cartId = cart?.id
  const key = cartLinesKey(cart)
  const hasBag = bag !== null
  const busy = bag?.busy ?? false
  const [answer, setAnswer] = useState<{ cartId: string; key: string; tip: CartTip | null } | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const gapRef = useRef<number | null | undefined>(gapCents)
  gapRef.current = gapCents
  const held = useRef(false)

  useEffect(() => {
    setDismissed(cartId ? wasDismissed(cartId) : false)
  }, [cartId])

  useEffect(() => {
    if (!hasBag || !cartId || !key || busy || dismissed) return
    let current = true
    // A short pause lets a run of quantity taps settle into one question.
    const timer = window.setTimeout(() => {
      const now = Date.now()
      if (memory.reach !== null && !withinReach(gapRef.current, memory.reach) && now - memory.askedAt < REACH_RECHECK_MS) {
        setAnswer({ cartId, key, tip: null })
        return
      }
      memory.askedAt = now
      getCartTip(cartId)
        .then(({ tip, reach }) => {
          memory = { reach, askedAt: memory.askedAt }
          if (current) setAnswer({ cartId, key, tip })
        })
        .catch(() => current && setAnswer({ cartId, key, tip: null }))
    }, ASK_PAUSE_MS)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [hasBag, cartId, key, busy, dismissed])

  // The bag shows a new quantity at once, but the cart the quote belongs to changes only when the server answers. Until the
  // bag is settled the quote may describe a cart that is no longer on screen, so it is treated like a quote on its way.
  const unsettled = bag?.totalsSettled === false
  const waiting = (!!answer && answer.key !== key) || (!!answer && unsettled)
  const lastWasTip = !!answer && answer.cartId === cartId && answer.tip !== null
  const placeholder = !!bag && !!cartId && !!key && !dismissed && waiting && lastWasTip && withinReach(gapCents, memory.reach)
  useEffect(() => {
    held.current = placeholder
  }, [placeholder])

  if (!bag || !cartId || !key || dismissed) return null
  const tip = !waiting && !unsettled && answer && answer.cartId === cartId && tipIsCurrent(answer.tip, cart) ? answer.tip : null
  if (!tip) {
    if (!placeholder) return null
    // Same height as the tip, no words and no button: the old quote is gone and nothing stale can be pressed.
    return <div aria-hidden="true" className="mt-3 min-h-[5.25rem] border-t border-hairline" style={tipHeight > 0 ? { minHeight: tipHeight } : undefined} data-testid="cart-tip-pending" />
  }
  return (
    <TipBody
      tip={tip}
      soft={!held.current}
      onAdd={() => {
        void bag.add(tip.variant_id, 1, { title: tip.title, thumbnail: tip.thumbnail })
      }}
      onDismiss={() => {
        try {
          window.sessionStorage.setItem(dismissedKey(cartId), "1")
        } catch {
          // Without storage the choice lasts until the page is left.
        }
        setDismissed(true)
      }}
    />
  )
}

function TipBody({ tip, soft, onAdd, onDismiss }: { tip: CartTip; soft: boolean; onAdd: () => void; onDismiss: () => void }) {
  const [open, setOpen] = useState(!soft)
  useEffect(() => {
    if (open) return
    const frame = window.requestAnimationFrame(() => setOpen(true))
    return () => window.cancelAnimationFrame(frame)
  }, [open])
  const { price, effect } = tipSentence(tip)
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    const height = section.current?.offsetHeight ?? 0
    if (height > 0) tipHeight = height
  })
  return (
    // A tip that was not held a slot grows from nothing; reduced motion switches it on at once.
    <div
      className={`mt-3 grid transition-[grid-template-rows] duration-base ease-standard motion-reduce:transition-none ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
      data-testid="cart-tip-open"
      data-open={open ? "true" : "false"}
    >
      <div className="min-h-0 overflow-hidden">
      <section ref={section} aria-label="Lower your shipping" className="flex min-h-[5.25rem] flex-col gap-2 border-t border-hairline pt-3" data-testid="cart-tip">
        <p className="text-small-regular text-fg">
          <span className="font-semibold">{tip.title}</span>
          {tip.size_label ? <span className="text-fg-muted"> · {tip.size_label}</span> : null}
          {tip.shipping_to_cents === 0 ? " makes shipping free." : ` lowers shipping to $${(tip.shipping_to_cents / 100).toFixed(2)}.`}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button type="button" className="min-h-11 rounded-btn bg-action px-4 text-small-semi text-action-fg" onClick={onAdd}>
            {price}
          </button>
          <span className="text-small-semi text-fg" data-testid="cart-tip-effect">{effect}</span>
          <button type="button" className="min-h-11 px-2 text-small-regular text-fg-muted underline" onClick={onDismiss}>
            No thanks
          </button>
        </div>
      </section>
      </div>
    </div>
  )
}
