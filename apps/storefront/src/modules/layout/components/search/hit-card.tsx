"use client"

import { SEARCH_IMAGE_SIZES } from "@lib/util/catalog-image-sizes"
import type { SmartSearchHit } from "@lib/data/smart-search"
import { formatPrice } from "@lib/util/format-price"
import { normalizeStrain } from "@lib/util/strain"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { clsx as clx } from "clsx"
import StrainLabel from "@modules/design/components/strain-label"
import { PlusIcon } from "@modules/design/components/icons"
import {
  isModifiedClick,
  useOpenProduct,
} from "@modules/products/hooks/use-open-product"
import ProductPhoto from "@modules/products/components/product-photo"
import { useRef } from "react"

/**
 * A search result. The search API returns light hits (no sizes), so the whole
 * card and its "+" open the product sheet, where the size is chosen.
 */
export default function SearchHitCard({ hit, priority, eager }: {
  hit: SmartSearchHit
  priority?: boolean
  eager?: boolean
}) {
  const openProduct = useOpenProduct()
  const imageRef = useRef<HTMLDivElement>(null)
  const soldOut = !hit.in_stock
  const price = hit.price_from !== null ? formatPrice(hit.price_from, "usd") : null
  const ranged = hit.price_from !== null && hit.price_to != null && hit.price_to > hit.price_from
  const label = ranged ? `From ${price}` : price

  const open = (event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>) => {
    if (isModifiedClick(event)) return
    event.preventDefault()
    openProduct(hit.handle, imageRef.current)
  }

  return (
    <article
      className="rf-search-hit flex h-full w-full flex-col rounded-tile border border-hairline bg-panel"
      data-testid="search-hit"
      onPointerEnter={() => openProduct.warm(hit.handle)}
      onTouchStart={() => openProduct.warm(hit.handle)}
    >
      <LocalizedClientLink
        href={`/products/${hit.handle}`}
        onClick={open}
        tabIndex={-1}
        aria-hidden
        data-no-speculation
        className="block rounded-tile"
      >
        <div
          ref={imageRef}
          className="relative aspect-square overflow-hidden rounded-tile bg-panel-sunken"
        >
          {hit.thumbnail ? (
            <ProductPhoto
              src={hit.thumbnail}
              alt=""
              sizes={SEARCH_IMAGE_SIZES}
              priority={priority}
              loading={priority || eager ? "eager" : undefined}
              fetchPriority={priority ? "high" : undefined}
              quality={60}
              className={clx("p-tile-image-pad", soldOut && "opacity-40 grayscale")}
              draggable={false}
            />
          ) : (
            <div className="flex h-full items-center justify-center font-mono text-micro uppercase text-fg-muted">
              No image
            </div>
          )}
        </div>
      </LocalizedClientLink>
      <div className="my-2.5 flex flex-1 flex-col gap-1 px-2">
        <div className="min-h-[1.4rem]">
          <StrainLabel strain={normalizeStrain(hit.strain_type)} />
        </div>
        <h3 className="mt-1 min-h-11 font-display text-tile-name font-normal">
          <LocalizedClientLink
            href={`/products/${hit.handle}`}
            onClick={open}
            data-no-speculation
            className="block min-h-11 hover:underline"
          >
            <span className="line-clamp-2">{hit.title}</span>
          </LocalizedClientLink>
        </h3>
        <p className="min-h-[1.3em] truncate text-tile-brand">{hit.brand ?? " "}</p>
      </div>
      {soldOut || price === null ? (
        <button
          type="button"
          disabled
          className="flex min-h-price-btn w-full items-center justify-center rounded-btn border border-hairline-strong bg-panel-raised font-display text-tile-price font-medium text-fg-faint"
        >
          {price === null ? "Unavailable" : "Sold out"}
        </button>
      ) : (
        <button
          type="button"
          onClick={open}
          aria-haspopup="dialog"
          aria-label={`${label}, choose size for ${hit.title}`}
          className={clx(
            "flex min-h-price-btn w-full items-center [container-type:inline-size] rounded-btn border border-hairline-strong bg-action text-left font-display text-tile-price font-medium text-action-fg hover:bg-action-hover active:bg-action-pressed",
            ranged ? "gap-1 px-2" : "gap-2 px-2.5"
          )}
        >
          {/* Reserve the plus, gap and optional From. Short prices keep the same six-character allowance as $89.99. */}
          <span
            className="whitespace-nowrap"
            style={{
              fontSize: `clamp(0.6875rem, (100cqi - ${ranged ? "3.5rem" : "2rem"}) / ${Math.max(3.75, price.length * 0.625)}, 1em)`,
            }}
          >
            {ranged && <><span className="text-tile-meta">From</span>{" "}</>}{price}
          </span>
          <PlusIcon size={20} className="ml-auto shrink-0" />
        </button>
      )}
    </article>
  )
}
