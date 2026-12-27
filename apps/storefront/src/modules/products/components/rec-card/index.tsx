"use client"

import { useBag } from "@lib/context/bag-context"
import type { BuyAgainCard, RecommendationCard } from "@lib/data/recommendations"
import { formatPrice } from "@lib/util/format-price"
import { splitPrice } from "@lib/util/card-sizes"
import { sizeLabel } from "@lib/util/size-label"
import { SIZE_LABEL_CLASS } from "@lib/util/size-label-class"
import { normalizeStrain, prettifySlug } from "@lib/util/strain"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { clsx as clx } from "clsx"
import Stepper from "@modules/design/components/stepper"
import StrainLabel from "@modules/design/components/strain-label"
import ProductPhoto from "@modules/products/components/product-photo"
import { useRef, useState } from "react"
import { isModifiedClick, useOpenProduct } from "../../hooks/use-open-product"

type RecCardProps = {
  card: RecommendationCard | BuyAgainCard
  priority?: boolean
  className?: string
}

const isBuyAgain = (card: RecommendationCard | BuyAgainCard): card is BuyAgainCard =>
  "times_ordered" in card

/**
 * Card for the personalised rails (Buy again, Customers also bought, For you, Recently viewed). Same look as the menu
 * card (pale body, two-tone price, "Add to cart" bar), built from the lightweight recommendation card: photo (kept in
 * the contained frame, since the payload does not say whether it is a cut-out), brand, name, tier, strain, the server's
 * `reason` as a small caption ("Because you bought X"), and the bar.
 *
 * Buy-again cards know the size last bought: a size chip shows it and "Add to cart" adds that size with one tap (and
 * becomes a stepper). Every other card does not know a size, so its "Choose size" bar opens the product sheet.
 */
export default function RecCard({ card, priority, className }: RecCardProps) {
  const bag = useBag()
  const openProduct = useOpenProduct()
  const imageRef = useRef<HTMLDivElement>(null)
  const [justAdded, setJustAdded] = useState(false)

  const buy = isBuyAgain(card) ? card : null
  const variant = buy
    ? buy.variant?.in_stock
      ? buy.variant
      : buy.alternative_variant?.in_stock
      ? buy.alternative_variant
      : null
    : null
  const price = variant?.price ?? card.from_price
  const size = variant
    ? sizeLabel({ title: variant.title, denomination: variant.denomination, unit: variant.unit })
    : null
  const soldOut = !card.in_stock && !variant
  const quantity = variant ? bag.quantityOf(variant.id) : 0
  const atLimit = !!variant && quantity >= bag.ordinaryLimit(variant.id)
  const action = atLimit ? "Maximum in cart" : "Add to cart"
  const open = () => openProduct(card.handle, imageRef.current)
  const onProductClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (isModifiedClick(event)) return
    event.preventDefault()
    open()
  }

  const addOne = () => {
    if (!variant) return open()
    setJustAdded(true)
    void bag.add(variant.id, 1, {
      source: imageRef.current,
      thumbnail: card.thumbnail,
      title: card.title,
    })
  }

  const split = price !== null ? splitPrice(formatPrice(price, card.currency_code)) : null

  return (
    <article
      className={clx("rf-catalog-card relative flex h-full w-full flex-col overflow-hidden rounded-tile bg-card text-fg", className)}
      data-testid="rec-card"
      onPointerEnter={() => openProduct.warm(card.handle)}
      onTouchStart={() => openProduct.warm(card.handle)}
    >
      <LocalizedClientLink
        href={`/products/${card.handle}`}
        onClick={onProductClick}
        tabIndex={-1}
        aria-hidden
        data-no-speculation
        className="block"
      >
        <div
          ref={imageRef}
          className="relative aspect-square overflow-hidden bg-card-well"
        >
          {card.thumbnail ? (
            <ProductPhoto
              src={card.thumbnail}
              alt=""
              sizes="(min-width: 1280px) 230px, (min-width: 1200px) 18vw, (min-width: 992px) 23vw, (min-width: 768px) 29vw, (min-width: 576px) 38vw, 46vw"
              quality={60}
              priority={priority}
              className={clx(
                "p-tile-image-pad",
                soldOut && "opacity-40 grayscale"
              )}
              draggable={false}
            />
          ) : (
            <div className="flex h-full items-center justify-center font-display text-micro uppercase tracking-widest text-fg-muted">
              No image
            </div>
          )}
        </div>
      </LocalizedClientLink>

      <div className="rf-catalog-card-body flex flex-1 flex-col gap-1 p-2">
        {card.brand && <p className="truncate font-display text-tile-brand text-fg-muted">{card.brand}</p>}
        <h3 className="font-display text-tile-name font-normal text-fg">
          <LocalizedClientLink
            href={`/products/${card.handle}`}
            onClick={onProductClick}
            data-no-speculation
            className="block min-h-11 hover:underline"
          >
            <span className="line-clamp-2">{card.title}</span>
          </LocalizedClientLink>
        </h3>
        <div className="mt-auto flex flex-wrap items-end justify-between gap-x-2 gap-y-1 pt-1">
          <div className="flex min-w-0 max-w-full flex-col gap-0.5">
            {card.tier && (
              <p className="font-display text-tile-meta font-medium uppercase tracking-[0.14em] text-fg-muted [overflow-wrap:break-word]">
                {prettifySlug(card.tier)}
              </p>
            )}
            <StrainLabel strain={normalizeStrain(card.strain_type)} className="self-start" />
          </div>
          {split && !soldOut && (
            <p className="ml-auto shrink-0 font-display text-tile-price font-light tracking-tighter leading-none">
              <span className="text-fg">{split.symbol}</span>
              <span className="text-price-pink">{split.amount}</span>
            </p>
          )}
        </div>
        {card.reason && (
          <p
            className="line-clamp-2 font-display text-note text-fg-muted"
            data-testid="rec-reason"
          >
            {card.reason}
          </p>
        )}
      </div>

      {variant && size && !soldOut && (
        <div className="flex gap-0.5 bg-band px-1 py-1" data-testid="rec-size">
          <span className={clx(SIZE_LABEL_CLASS, "flex min-h-11 min-w-11 items-center justify-center rounded-chip bg-white px-0.5 text-magenta-deep")}>
            <span className="truncate">{size}</span>
          </span>
        </div>
      )}

      {soldOut || price === null ? (
        <button
          type="button"
          disabled
          className="flex min-h-11 w-full items-center justify-center bg-band-chip font-display text-body font-bold text-white"
        >
          Sold out
        </button>
      ) : variant && quantity > 0 ? (
        <Stepper
          variant="action"
          fullWidth
          quantity={quantity}
          label={size ? `${card.title}, ${size}` : card.title}
          busy={bag.isBusy(variant.id)}
          maxReached={atLimit}
          enter={justAdded}
          className="rf-card-bar min-h-11 !rounded-none"
          onDecrease={() => bag.add(variant.id, -1, { title: card.title })}
          onIncrease={() =>
            bag.add(variant.id, 1, {
              source: imageRef.current,
              thumbnail: card.thumbnail,
              title: card.title,
            })
          }
        />
      ) : (
        <button
          type="button"
          onClick={addOne}
          disabled={atLimit}
          aria-label={
            variant
              ? `${action}: ${card.title}${size ? `, ${size}` : ""}, ${formatPrice(price, card.currency_code)}`
              : `Choose size for ${card.title}, from ${formatPrice(price, card.currency_code)}`
          }
          aria-haspopup={variant ? undefined : "dialog"}
          className="rf-card-bar flex min-h-11 w-full items-center justify-center bg-action px-2.5 font-display text-body font-medium text-action-fg hover:bg-action-hover active:bg-action-pressed disabled:opacity-60"
          data-again=""
          data-testid="rec-price-button"
        >
          {variant ? action : "Choose size"}
        </button>
      )}
    </article>
  )
}
