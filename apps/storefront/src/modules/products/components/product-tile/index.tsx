"use client"

import { CATALOG_IMAGE_SIZES } from "@lib/util/catalog-image-sizes"
import { ChipBolt } from "@modules/common/icons/sticker"
import type { CardItem } from "@lib/data/catalog"
import { useBag } from "@lib/context/bag-context"
import { formatPrice } from "@lib/util/format-price"
import { defaultSizeId, splitPrice } from "@lib/util/card-sizes"
import { SIZE_LABEL_CLASS } from "@lib/util/size-label-class"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { clsx as clx } from "clsx"
import Badge from "@modules/design/components/badge"
import StrainLabel from "@modules/design/components/strain-label"
import Stepper from "@modules/design/components/stepper"
import { BagIcon } from "@modules/design/components/icons"
import { productBadges } from "@modules/design/components/badge"
import CardPhoto from "@modules/products/components/card-photo"
import BackInStockIdle from "@modules/products/components/back-in-stock/idle"
import dynamic from "next/dynamic"
import { useRef, useState } from "react"
import { isModifiedClick, useOpenProduct } from "../../hooks/use-open-product"

// Only a sold-out chosen size needs it: its code (and the stock-alert action it carries) is its own chunk, loaded after
// hydration and never rendered by the server (ssr: false), so no catalog page pays for it in the first load
// (scripts/route-js-budget.mjs lists this pair as deferred). The server HTML and the loading state show the same-size idle
// button (back-in-stock/idle.tsx), so nothing shifts when the chunk arrives.
const BackInStockButton = dynamic(() => import("@modules/products/components/back-in-stock"), {
  ssr: false,
  loading: () => <BackInStockIdle />,
})

type ProductTileProps = {
  item: CardItem
  /** Lets the first tiles of a page load eagerly. */
  priority?: boolean
  eager?: boolean
  imageSizes?: string
  className?: string
}

/**
 * Menu card in the original layout (docs/previous-app-ux.md, DECISIONS.md "Original layout"): the studio photo edge
 * to edge, a pale body with the name, brand and tier and the two-tone price of the CHOSEN size, a dark band with one
 * chip per size (the popular size carries a bolt and is chosen first), and a full-width "Add to cart" bar that
 * becomes a quantity stepper once the size is in the bag. Sizes, prices and stock are the catalog's own
 * (calculated_price / original_price, real stock): a sold-out size stays choosable so "Email me when it's back"
 * can be asked for it.
 */
export default function ProductTile({
  item,
  priority,
  eager,
  imageSizes = CATALOG_IMAGE_SIZES,
  className,
}: ProductTileProps) {
  const bag = useBag()
  const openProduct = useOpenProduct()
  const imageRef = useRef<HTMLDivElement>(null)
  // The add bar just turned into the stepper: play the morph once.
  const [justAdded, setJustAdded] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)

  const selected =
    item.variants.find((v) => v.id === (chosen ?? defaultSizeId(item.variants))) ?? item.variants[0] ?? null
  const quantity = selected ? bag.quantityOf(selected.id) : 0
  const productQuantity = bag.quantityOfProduct(item.variants.map((v) => v.id))
  const unitsLeft = selected?.stock ?? null
  const limitReached = selected !== null && unitsLeft !== null && quantity >= unitsLeft
  const canBuy = selected !== null && selected.purchasable && !item.soldOut

  const open = () => {
    openProduct(item.handle, imageRef.current)
  }

  const add = () => {
    if (!selected || !canBuy) return
    setJustAdded(true)
    void bag.add(selected.id, 1, {
      source: imageRef.current,
      thumbnail: item.thumbnail,
      title: item.title,
    })
  }

  const onProductClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (isModifiedClick(event)) return
    event.preventDefault()
    open()
  }

  const potency = item.potency
  const badges = item.soldOut ? [] : productBadges(item).slice(0, 2)
  // The price of the chosen size, from Medusa's calculated_price; the regular price is struck through only when a sale
  // price list lowers it (original_price above calculated_price).
  const price = selected ? splitPrice(formatPrice(selected.price, item.currency)) : null
  const regularPrice =
    selected?.originalPrice != null ? formatPrice(selected.originalPrice, item.currency) : null
  const brandName = item.brands.map((b) => b.name).join(", ")
  const linkLabel = `Open page for ${item.title}${item.brand ? ` from ${item.brand}` : ""}`

  return (
    <article
      className={clx("rf-catalog-card relative flex h-full w-full flex-col overflow-hidden rounded-tile bg-card text-fg", className)}
      data-testid="product-wrapper"
      onPointerEnter={() => openProduct.warm(item.handle)}
      onTouchStart={() => openProduct.warm(item.handle)}
      onFocus={() => openProduct.warm(item.handle)}
    >
      <LocalizedClientLink
        href={`/products/${item.handle}`}
        onClick={onProductClick}
        tabIndex={-1}
        aria-hidden
        data-no-speculation
        className="group block"
        data-testid="product-link"
      >
        <div
          ref={imageRef}
          className="relative aspect-square overflow-hidden bg-card-well"
        >
          {item.thumbnail ? (
            <CardPhoto
              src={item.thumbnail}
              alt=""
              sizes={imageSizes}
              quality={75}
              cutout={item.photoCutout}
              priority={priority}
              loading={priority || eager ? "eager" : undefined}
              fetchPriority={priority ? "high" : undefined}
              className={clx(item.soldOut && "opacity-40 grayscale")}
              draggable={false}
            />
          ) : (
            <div className="flex h-full items-center justify-center font-display text-micro uppercase tracking-widest text-fg-muted">
              No image
            </div>
          )}
          {badges.length > 0 && (
            <div className="absolute left-2 top-2 flex flex-wrap gap-1">
              {badges.map((b) => (
                <Badge key={b.label} tone={b.tone}>
                  {b.label}
                </Badge>
              ))}
            </div>
          )}
        </div>
      </LocalizedClientLink>

      {/* Fixed order from the top (brand, name, tier, strain and price), each line reserved even when empty, so the lines of
          neighbouring cards sit at the same height whatever a card holds; the spare height goes above the sizes. */}
      <div className="rf-catalog-card-body flex flex-1 flex-col gap-1 p-2">
        {brandName ? (
          <p className="truncate font-display text-tile-brand text-fg-muted">{brandName}</p>
        ) : (
          <p className="font-display text-tile-brand" aria-hidden>
            {" "}
          </p>
        )}
        <h3
          className="font-display text-tile-name font-normal text-fg"
          data-testid="product-title"
        >
          <LocalizedClientLink
            href={`/products/${item.handle}`}
            onClick={onProductClick}
            aria-label={linkLabel}
            data-no-speculation
            className="block min-h-11 hover:underline"
          >
            <span className="line-clamp-2 min-h-[2lh]">{item.title}</span>
          </LocalizedClientLink>
        </h3>

        {item.tierLabel ? (
          <p className="pt-1 font-display text-tile-meta font-medium uppercase tracking-[0.14em] text-fg-muted [overflow-wrap:break-word]">
            {item.tierLabel}
          </p>
        ) : (
          <p className="pt-1 font-display text-tile-meta" aria-hidden>
            {" "}
          </p>
        )}
        <div className="flex items-start justify-between gap-x-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            {item.variants.length === 1 && selected && (
              <p className="truncate font-display text-tile-meta text-fg-muted">{selected.label}</p>
            )}
            <StrainLabel strain={item.strain} className="self-start" />
            {potency && (
              <p className="truncate font-display text-tile-meta text-fg-muted">{potency}</p>
            )}
          </div>
          {price && (
            <p className="ml-auto shrink-0 text-right font-display font-light leading-none" data-testid="tile-price">
              <span className="sr-only">{selected ? `${selected.label}: ` : ""}</span>
              <span className="text-tile-price tracking-tighter">
                <span className="text-fg">{price.symbol}</span>
                <span className="text-price-pink">{price.amount}</span>
              </span>
              {regularPrice && (quantity === 0 || bag.totalsSettled) && (
                <del className="block pt-0.5 text-tile-meta font-medium text-fg-muted">{regularPrice}</del>
              )}
            </p>
          )}
        </div>
        {/* One status row per card: a multi-size card says "Updating cart" in its bag badge below, so this line is
            only for single-size cards (review cart-live-fixes, finding 2). */}
        {quantity > 0 && !bag.totalsSettled && item.variants.length <= 1 && (
          <p className="font-display text-tile-meta text-fg-muted">Updating cart</p>
        )}
        {productQuantity > 0 && item.variants.length > 1 && (
          <p
            className="inline-flex min-w-0 items-center gap-1 font-display text-tile-meta text-fg-muted [overflow-wrap:anywhere]"
            data-testid="tile-bag-badge"
            aria-busy={!bag.totalsSettled || undefined}
          >
            <BagIcon size={12} className="shrink-0" />
            <span>{bag.totalsSettled ? `${productQuantity} in cart` : "Updating cart"}</span>
          </p>
        )}
      </div>

      {item.variants.length > 0 && (
        <div
          role="group"
          aria-label={`Sizes for ${item.title}`}
          className="flex flex-wrap gap-0.5 bg-band px-1 py-1"
          data-testid="tile-sizes"
        >
          {item.variants.map((v) => {
            const active = v.id === selected?.id
            const soldOut = !v.purchasable
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  setChosen(v.id)
                  setJustAdded(false)
                }}
                aria-pressed={active}
                data-testid="tile-size"
                className={clx(
                  // Equal shares of the row (basis 0), never narrower than the label (min-w-fit), so rows wrap by label width; the
                  // label's own 2rem minimum plus the padding keeps every chip at least 44 px wide.
                  SIZE_LABEL_CLASS,
                  "relative flex min-h-11 min-w-fit flex-1 basis-0 items-center justify-center whitespace-nowrap rounded-chip px-1.5 focus-visible:outline-white",
                  active ? "bg-white text-magenta-deep" : "bg-band-chip text-white hover:brightness-125",
                  soldOut && "line-through decoration-1"
                )}
              >
                <span className="inline-block min-w-8 text-center">{v.label}</span>
                {v.popular && v.purchasable && item.variants.length > 1 && (
                  <ChipBolt />
                )}
                {v.popular && v.purchasable && item.variants.length > 1 && <span className="sr-only"> (popular)</span>}
                {soldOut && <span className="sr-only"> (sold out)</span>}
              </button>
            )
          })}
        </div>
      )}

      {canBuy && selected && quantity > 0 ? (
        <Stepper
          variant="action"
          fullWidth
          quantity={quantity}
          label={`${item.title}, ${selected.label}`}
          busy={bag.isBusy(selected.id) || !bag.totalsSettled}
          maxReached={limitReached}
          enter={justAdded}
          className="rf-card-bar min-h-11 !rounded-none"
          onDecrease={() => bag.setQuantity(selected.id, quantity - 1, { title: item.title })}
          onIncrease={() =>
            bag.setQuantity(selected.id, quantity + 1, {
              source: imageRef.current,
              thumbnail: item.thumbnail,
              title: item.title,
            })
          }
        />
      ) : canBuy && selected ? (
        <button
          type="button"
          onClick={add}
          aria-label={`Add to cart: ${item.title}, ${selected.label}, ${formatPrice(selected.price, item.currency)}`}
          className="rf-card-bar flex min-h-11 w-full items-center justify-center bg-action px-2.5 font-display text-body font-medium text-action-fg hover:bg-action-hover active:bg-action-pressed disabled:opacity-60"
          data-testid="tile-price-button"
        >
          Add to cart
        </button>
      ) : (
        <>
          <button
            type="button"
            disabled
            className="flex min-h-11 w-full items-center justify-center bg-band-chip font-display text-body font-bold text-white"
            data-testid="tile-sold-out"
          >
            Sold out
          </button>
          {selected && (
            <div className="bg-card p-2">
              <BackInStockButton key={selected.id} variantId={selected.id} sizeLabel={selected.label} compact />
            </div>
          )}
        </>
      )}
    </article>
  )
}
