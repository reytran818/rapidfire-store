"use client"

import { useBag } from "@lib/context/bag-context"
import { CatalogVariant } from "@lib/data/catalog"
import { formatPrice } from "@lib/util/format-price"
import { clx } from "@modules/common/components/ui"
import { PlusIcon, Stepper } from "@modules/design"
import { useState } from "react"

type AddToBagButtonProps = {
  variant: CatalogVariant | undefined
  currency: string
  productTitle: string
  /** Called after the click so the caller can show confirmation text. */
  onAdded?: () => void
  /** Product photo URL: the thumbnail that flies to the bag. */
  thumbnail?: string | null
  /** "bar" is the taller phone bottom-bar version (76px), "pdp" the 60px one. */
  height?: "pdp" | "bar"
}

/**
 * The "Add to cart $X +" button of the product view (spec 3.7): two lines
 * ("Add to cart" over the price) and a plus on the right. Once the size is in
 * the bag the same box becomes a "- 1 +" stepper. One component for both the
 * in-column and the sticky phone placement, so the add-to-bag micro-interaction
 * attaches in one place.
 */
export default function AddToBagButton({
  variant,
  currency,
  productTitle,
  onAdded,
  thumbnail,
  height = "pdp",
}: AddToBagButtonProps) {
  const bag = useBag()
  const [justAdded, setJustAdded] = useState(false)
  const fly = () => ({
    source: document.querySelector("[data-pdp-image]"),
    thumbnail,
    stock: variant?.stock,
    title: productTitle,
  })
  const inBag = variant ? bag.quantityOf(variant.id) : 0
  const atLimit = !!variant && inBag >= bag.ordinaryLimit(variant.id, variant.stock)
  const canAdd = !!variant && variant.purchasable && !atLimit
  const busy = variant ? bag.isBusy(variant.id) : false
  const price = variant ? formatPrice(variant.price, currency) : ""
  const box = height === "bar" ? "min-h-bottom-bar" : "min-h-pdp-add"

  if (variant && variant.purchasable && inBag > 0) {
    return (
      <Stepper
        variant="action"
        fullWidth
        tall
        quantity={inBag}
        label={productTitle}
        busy={busy}
        maxReached={atLimit}
        enter={justAdded}
        onDecrease={() => bag.add(variant.id, -1, { title: productTitle })}
        onIncrease={() => bag.add(variant.id, 1, fly())}
        className={height === "bar" ? "!min-h-bottom-bar" : undefined}
      />
    )
  }

  return (
    <button
      type="button"
      onClick={async () => {
        if (!variant || !canAdd) return
        onAdded?.()
        setJustAdded(true)
        await bag.add(variant.id, 1, fly())
      }}
      disabled={!canAdd}
      data-again=""
      data-testid="add-product-button"
      className={clx(
        box,
        "flex w-full items-center rounded-btn border px-[30px] text-left font-display text-body font-semibold",
        canAdd
          ? "border-hairline-strong bg-action text-action-fg hover:bg-action-hover active:bg-action-pressed"
          : "cursor-not-allowed border-hairline-strong bg-panel-raised text-fg-faint"
      )}
    >
      <span className="flex flex-col gap-1">
        <span>
          {!variant
            ? "Choose size"
            : !variant.purchasable
            ? "Sold out"
            : atLimit
            ? "Maximum in cart"
            : "Add to cart"}
        </span>
        {canAdd && <span className="font-mono">{height === "bar" && variant?.label ? variant.label + " · " : " "}{price}</span>}
        {canAdd && <span className="sr-only"> for {productTitle}</span>}
      </span>
      {canAdd && <PlusIcon size={24} className="ml-auto shrink-0" />}
    </button>
  )
}
