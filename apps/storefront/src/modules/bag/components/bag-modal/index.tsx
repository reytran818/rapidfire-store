"use client"

import { useBag } from "@lib/context/bag-context"
import { COMPLIANCE_NOTICE } from "@lib/store-config"
import { convertToLocale } from "@lib/util/money"
import { bundleOf } from "@lib/util/bundle-line"
import { metaValue, sizeLabel } from "@lib/util/size-label"
import { SIZE_LABEL_CLASS } from "@lib/util/size-label-class"
import { HttpTypes } from "@medusajs/types"
import DiscountCode from "@modules/checkout/components/discount-code"
import RemoveBundleButton from "@modules/deals/components/remove-bundle-button"
import BundleLabel from "@modules/deals/components/bundle-label"
import StoreCreditControl from "@modules/checkout/components/store-credit"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import Overlay from "@modules/common/components/overlay"
import { clx } from "@modules/common/components/ui"
import { ActionButton, Stepper } from "@modules/design"
import ProductRail from "@modules/products/components/product-rail"
import RecRail from "@modules/products/components/rec-rail"
import Sticker from "@modules/common/icons/sticker"
import TickNumber from "@modules/common/components/tick-number"
import { useAlsoBought } from "@lib/hooks/use-also-bought"
import { alsoBoughtHeading } from "@lib/util/also-bought-heading"
import ProductPhoto from "@modules/products/components/product-photo"
import { dur, prefersReducedMotion } from "@lib/motion/tokens"
import { TrackViewCart } from "@modules/tracking/commerce-trackers"
import { ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { removedLines } from "./ghosts"

type BagLine = HttpTypes.StoreCartLineItem

const UPSELL_SIZE = 10

const checkoutStep = (cart: HttpTypes.StoreCart) => {
  if (!cart.shipping_address?.address_1 || !cart.email) return "address"
  if (!cart.shipping_methods?.length) return "delivery"
  return "payment"
}

const money = (amount: number, currency: string) =>
  convertToLocale({ amount, currency_code: currency })

/**
 * Per-line stock state from the catalog's units left: badge text + tone. Only the hard limits show (out of stock,
 * or more in the bag than is left); no "low stock" countdown (docs/product-marketing-context.md, section 5).
 */
const stockBadge = (
  left: number | null | undefined,
  quantity: number
): { text: string; tone: "danger" | "warn" } | null => {
  if (typeof left !== "number") return null
  if (left <= 0) return { text: "Out of stock", tone: "danger" }
  if (quantity > left)
    return { text: `Only ${left} available`, tone: "danger" }
  return null
}

/**
 * The bag (spec 3.8): a full-height panel, 768px wide on tablet and up, a
 * full-screen sheet on phones. Title and close, minimum-order notice, line
 * items with steppers and stock badges, a rail ("Add to meet the order
 * minimum", "Previously bought" for signed-in customers), the subtotal (no
 * fees), the compliance notice, then a pinned footer with "Apply promo" and
 * "Checkout". Checkout is disabled below the order minimum and while a line
 * asks for more than is in stock. The bag closes when its last item goes.
 */
export default function BagModal({ nudge }: { nudge?: ReactNode }) {
  const bag = useBag()
  const [promoOpen, setPromoOpen] = useState(false)

  // A removed line does not vanish: a copy slides out for one `base` duration
  // (transform and opacity) while the list closes up under it.
  // Only within one cart: a replaced cart's lines are never shown as removed from the new one.
  const cartId = bag.cart?.id ?? null
  const previousLines = useRef({ cartId, lines: bag.lines })
  const [ghosts, setGhosts] = useState<{ line: BagLine; index: number }[]>([])
  useEffect(() => {
    const replaced = previousLines.current.cartId !== cartId && previousLines.current.cartId !== null
    const gone = removedLines(previousLines.current, { cartId, lines: bag.lines })
    previousLines.current = { cartId, lines: bag.lines }
    if (replaced) setGhosts([])
    if (gone.length === 0 || bag.lines.length === 0 || prefersReducedMotion()) return
    setGhosts((g) => [...g, ...gone])
    const timer = window.setTimeout(
      () => setGhosts((g) => g.filter((x) => !gone.includes(x))),
      dur("base")
    )
    return () => window.clearTimeout(timer)
  }, [bag.lines, cartId])

  const rows = useMemo(() => {
    const list: (
      | { ghost: false; item: BagLine }
      | { ghost: true; line: BagLine }
    )[] = bag.lines.map((item) => ({ ghost: false, item }))
    ;[...ghosts]
      .sort((a, b) => a.index - b.index)
      .forEach((g) => list.splice(Math.min(g.index, list.length), 0, { ghost: true, line: g.line }))
    return list
  }, [bag.lines, ghosts])

  const cart = bag.cart
  const currency = cart?.currency_code ?? "usd"
  const { subtotal, belowMinimum, overStock } = bag
  const missing = Math.max(0, bag.orderMinimum - subtotal)

  const upsell = useMemo(() => {
    const inBag = new Set(bag.lines.map((l) => l.product_id))
    const pool = belowMinimum ? bag.upsellCheap : bag.upsellFeatured
    return pool.filter((i) => !inBag.has(i.id)).slice(0, UPSELL_SIZE)
  }, [bag.lines, bag.upsellCheap, bag.upsellFeatured, belowMinimum])

  // "Buy again" (signed-in customers): their usual products that are not in the bag yet.
  const bought = useMemo(() => {
    const inBag = new Set(bag.lines.map((l) => l.product_id))
    return bag.buyAgain.filter((c) => !inBag.has(c.id)).slice(0, UPSELL_SIZE)
  }, [bag.lines, bag.buyAgain])

  // "Customers also bought" (or "Related products", alsoBoughtHeading) for the newest line in the bag. The endpoint falls
  // back to similar products, so it is rarely empty; the featured rail covers
  // the rest.
  const anchorProductId = bag.lines[0]?.product_id ?? null
  const alsoBoughtAll = useAlsoBought(anchorProductId, bag.isOpen && !belowMinimum)
  const alsoBought = useMemo(() => {
    const inBag = new Set(bag.lines.map((l) => l.product_id))
    return alsoBoughtAll.filter((c) => !inBag.has(c.id)).slice(0, UPSELL_SIZE)
  }, [alsoBoughtAll, bag.lines])
  const alsoTitle = alsoBoughtHeading(alsoBought).title

  const discount = cart?.discount_total ?? 0
  const promotions = cart?.promotions ?? []
  const blocked = belowMinimum || overStock

  const rails = (
    <>
      {bought.length > 0 && (
        <section aria-labelledby="bag-bought" className="pt-5" data-testid="bag-buy-again">
          <h3 id="bag-bought" className="mb-3 font-display text-[1.25rem] font-bold leading-none">
            Buy again
          </h3>
          <RecRail cards={bought} label="Buy again" edge="modal" compact />
        </section>
      )}
      {!belowMinimum && alsoBought.length > 0 && (
        <section aria-labelledby="bag-also" className="pt-5" data-testid="bag-also-bought">
          <h3 id="bag-also" className="mb-3 font-display text-[1.25rem] font-bold leading-none">
            {alsoTitle}
          </h3>
          <RecRail cards={alsoBought} label={alsoTitle} edge="modal" compact />
        </section>
      )}
      {(belowMinimum || alsoBought.length === 0) && upsell.length > 0 && (
        <section aria-labelledby="bag-upsell" className="pt-5">
          <h3 id="bag-upsell" className="mb-3 font-display text-[1.25rem] font-bold leading-none">
            {belowMinimum ? "Add to meet the order minimum" : "You might also like"}
          </h3>
          <ProductRail
            items={upsell}
            label={belowMinimum ? "Add to meet the order minimum" : "You might also like"}
            edge="modal"
            compact
          />
        </section>
      )}
    </>
  )

  return (
    <Overlay
      open={bag.isOpen}
      onClose={bag.closeBag}
      size="bag"
      title="Your cart"
      data-testid="bag-modal"
    >
      <TrackViewCart cart={bag.cart} open={bag.isOpen} />
      {bag.lines.length === 0 ? (
        <div className="rf-cart-sheet flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
          <div
            className="flex flex-col items-start gap-4 px-modal-pad py-8"
            data-rf-accent="empty"
            data-testid="bag-empty"
          >
            <Sticker shape="receipt" size={20} />
            <p className="border-t border-hairline-strong pt-3 font-display text-section-title font-bold">
              Your cart is empty
            </p>
            <p className="text-body text-fg-muted">
              Add something from the menu and it will show up here.
            </p>
            <ActionButton onClick={bag.closeBag} size="lg" fullWidth>
              Shop now
            </ActionButton>
          </div>
          <div className="px-modal-pad pb-6">{rails}</div>
        </div>
      ) : (
        <>
          <div className="rf-cart-sheet flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-modal-pad pb-4">
            {belowMinimum && (
              <p
                role="status"
                className="mb-4 mt-2 rounded-btn border border-hairline-strong bg-panel px-3.5 py-3.5 text-body font-medium text-fg"
                data-testid="bag-minimum-notice"
              >
                Your cart is under the {money(bag.orderMinimum, currency)} minimum.
                Add {money(missing, currency)} more to check out.
              </p>
            )}

            {overStock && (
              <p
                role="alert"
                className="mb-2 mt-2 rounded-panel border border-hairline-strong px-4 py-3 text-body font-medium text-danger"
                data-testid="bag-stock-error"
              >
                Some items are no longer available in the amount in your cart.
                Lower the quantity or remove them to check out.
              </p>
            )}

            <ul data-testid="bag-items">
              {rows.map((row) => {
                if (row.ghost) {
                  return (
                    <li
                      key={`ghost-${row.line.id}`}
                      aria-hidden
                      className="rf-row-out pointer-events-none flex items-center gap-3 py-4"
                    >
                      <span className="relative size-14 shrink-0 overflow-hidden rounded-btn bg-panel-sunken" />
                      <p className="line-clamp-2 min-w-0 flex-1 font-display text-body font-bold leading-tight">
                        {row.line.product_title ?? row.line.title}
                      </p>
                    </li>
                  )
                }
                const item = row.item
                const name = item.product_title ?? item.title
                const variantTitle = sizeLabel({
                  title: item.variant_title ?? item.variant?.title,
                  denomination: metaValue(item.variant?.metadata, "denomination"),
                  unit: String(metaValue(item.product?.metadata, "unit") ?? ""),
                })
                const bundle = bundleOf(item)
                const badge = bundle
                  ? null
                  : stockBadge(
                      item.variant_id ? bag.stockOf(item.variant_id) : undefined,
                      item.quantity
                    )
                const maxReached =
                  item.variant_id !== null &&
                  typeof bag.stockOf(item.variant_id!) === "number" &&
                  item.quantity >= (bag.stockOf(item.variant_id!) as number)
                return (
                  <li
                    key={item.id}
                    className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 py-4 small:grid-cols-[auto_minmax(0,1fr)_auto]"
                    data-testid="cart-item"
                  >
                    <LocalizedClientLink
                      href={`/products/${item.product_handle}`}
                      aria-label={name}
                      className="relative size-14 shrink-0 overflow-hidden rounded-btn bg-panel-sunken"
                    >
                      {item.thumbnail && (
                        <ProductPhoto
                          src={item.thumbnail}
                          alt=""
                          sizes="56px"
                          className="p-1"
                        />
                      )}
                    </LocalizedClientLink>
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-display text-body font-medium leading-tight">
                        {name}
                      </p>
                      {variantTitle && (
                        <p className={`${SIZE_LABEL_CLASS} mt-0.5 text-fg-muted`}>
                          {variantTitle}
                        </p>
                      )}
                      {bundle && <BundleLabel bundle={bundle} />}
                      {badge && (
                        <p
                          className={clx(
                            "mt-1 inline-block rounded-chip border px-1.5 py-px font-mono text-chip font-bold uppercase",
                            badge.tone === "danger"
                              ? "border-hairline-strong text-danger"
                              : "border-hairline-strong text-fg"
                          )}
                          data-testid="cart-item-stock"
                        >
                          {badge.text}
                        </p>
                      )}
                    </div>
                    <div className="col-start-2 flex min-w-0 flex-col items-end gap-2 small:col-start-3">
                      <p
                        className="font-display text-body font-medium tabular-nums"
                        data-testid="cart-item-price"
                      >
                        {money(item.unit_price * item.quantity, currency)}
                        {typeof item.compare_at_unit_price === "number" &&
                          item.compare_at_unit_price > item.unit_price && (
                            <span
                              className="ml-1.5 font-normal text-fg-muted line-through"
                              data-testid="cart-item-original-price"
                            >
                              {money(
                                item.compare_at_unit_price * item.quantity,
                                currency
                              )}
                            </span>
                          )}
                      </p>
                      {bundle ? (
                        <>
                          <span className="font-mono text-chip text-fg-muted" data-testid="cart-item-qty-fixed">
                            Qty {item.quantity}
                          </span>
                          <RemoveBundleButton instanceId={bundle.instance_id} title={bundle.deal_title ?? "Deal"} />
                        </>
                      ) : (
                        item.variant_id && (
                        <Stepper
                          variant="compact"
                          quantity={item.quantity}
                          label={name}
                          busy={bag.isBusy(item.variant_id)}
                          maxReached={maxReached}
                          onDecrease={() =>
                            bag.setQuantity(item.variant_id!, item.quantity - 1)
                          }
                          onIncrease={() =>
                            bag.setQuantity(item.variant_id!, item.quantity + 1)
                          }
                        />
                        )
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>

            {/* Shipping progress sits right under the lines, above the recommendation rails. */}
            {nudge && <div className="pt-4">{nudge}</div>}

            <dl data-rf-accent="receipt" className="mt-4 border-t border-hairline-strong pt-4">
              <div className="flex items-center justify-between font-mono text-body">
                <dt>Subtotal</dt>
                <dd
                  className="font-bold tabular-nums"
                  data-testid="cart-subtotal"
                  data-value={subtotal}
                >
                  <TickNumber
                    value={subtotal}
                    format={(amount) => money(amount, currency)}
                  />
                </dd>
              </div>
              {discount > 0 && (
                <div className="mt-1 flex items-center justify-between font-mono text-body text-fg-muted">
                  <dt>Discount</dt>
                  <dd className="tabular-nums">- {money(discount, currency)}</dd>
                </div>
              )}
            </dl>
            <p className="mt-1 text-note text-fg-muted">
              Delivery is calculated at checkout. Tax is included in prices.
            </p>

            {/* Rewards: "Use store credit" and the cash-back nudge (renders nothing while the programme is off). */}
            {cart && (
              <div className="mt-3" data-testid="bag-store-credit">
                <StoreCreditControl cart={cart} />
              </div>
            )}

            <div
              className="mt-4 rounded-btn border border-hairline p-4 text-note leading-relaxed"
              data-testid="compliance-notice"
            >
              <strong className="uppercase">{COMPLIANCE_NOTICE.heading}: </strong>
              {COMPLIANCE_NOTICE.body}
            </div>

            {promoOpen && cart && (
              <div className="mt-4" data-testid="bag-promo">
                <DiscountCode cart={cart} alwaysOpen />
              </div>
            )}
            {!promoOpen && promotions.length > 0 && cart && (
              <div className="mt-4">
                <DiscountCode cart={cart} alwaysOpen hideForm />
              </div>
            )}
            <div className="mt-4">{rails}</div>
          </div>

          <div className="rf-cart-footer z-bag-footer grid shrink-0 grid-cols-[auto_minmax(0,1fr)] gap-3 border-t border-hairline bg-panel px-4 pb-4 pt-3">
            <ActionButton
              variant="outline"
              size="lg"
              className="!whitespace-normal !px-3"
              onClick={() => setPromoOpen((v) => !v)}
              aria-expanded={promoOpen}
              data-testid="apply-promo-button"
            >
              Apply promo
            </ActionButton>
            {cart && !blocked ? (
              <ActionButton
                variant="primary"
                size="lg"
                href={`/checkout?step=${checkoutStep(cart)}`}
                data-testid="checkout-button"
              >
                Checkout
              </ActionButton>
            ) : (
              <ActionButton variant="primary" size="lg" disabled data-testid="checkout-button">
                Checkout
              </ActionButton>
            )}
          </div>
        </>
      )}
    </Overlay>
  )
}
