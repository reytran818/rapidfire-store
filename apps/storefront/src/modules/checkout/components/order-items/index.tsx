import { bundleOf } from "@lib/util/bundle-line"
import type { HttpTypes } from "@medusajs/types"
import LineItemOptions from "@modules/common/components/line-item-options"
import LineItemPrice from "@modules/common/components/line-item-price"
import BundleLabel from "@modules/deals/components/bundle-label"
import StaticProductPhoto, { getProductPhotoAttributes } from "@modules/products/components/product-photo/static"

/** What is in the cart, newest first. A list to read, drawn on the server: checkout loads no script for it. */
export default function OrderItems({ cart }: { cart: HttpTypes.StoreCart }) {
  const items = [...(cart.items ?? [])].sort((a, b) => ((a.created_at ?? "") > (b.created_at ?? "") ? -1 : 1))
  return (
    <ul className="grid gap-4" data-testid="items-table">
      {items.map((item) => {
        const bundle = bundleOf(item)
        const photo = getProductPhotoAttributes(item.thumbnail ?? item.variant?.product?.images?.[0]?.url ?? null, { fill: true, sizes: "64px" })
        return (
          <li key={item.id} className="flex flex-wrap items-start gap-3" data-testid="product-row">
            {/* The name stands beside it, so the picture says nothing to a screen reader. */}
            <div className="relative aspect-square w-16 shrink-0 overflow-hidden rounded-tile bg-panel-sunken">
              {photo && <StaticProductPhoto attributes={photo} imageClassName="p-1.5" />}
            </div>
            <div className="min-w-0 flex-[1_1_7rem]">
              <p className="text-body font-medium text-fg [overflow-wrap:anywhere]" data-testid="product-title">
                {item.product_title}
              </p>
              <LineItemOptions variant={item.variant} data-testid="product-variant" />
              {bundle && <BundleLabel bundle={bundle} />}
              <p className="text-note text-fg-muted" data-testid="product-quantity">
                Quantity: {item.quantity}
              </p>
            </div>
            <LineItemPrice item={item} style="tight" currencyCode={cart.currency_code} />
          </li>
        )
      })}
    </ul>
  )
}
