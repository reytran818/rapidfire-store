"use client"

import { useAlsoBought } from "@lib/hooks/use-also-bought"
import RecRail from "@modules/products/components/rec-rail"
import { alsoBoughtHeading } from "@lib/util/also-bought-heading"

/** "Customers also bought" inside the product sheet (client fetch, public endpoint). */
export default function AlsoBoughtClient({ productId }: { productId: string }) {
  const cards = useAlsoBought(productId)
  if (cards.length === 0) return null
  const { title } = alsoBoughtHeading(cards)
  return (
    <section aria-labelledby={`also-${productId}`} className="mt-6" data-testid="sheet-also-bought">
      <h3 id={`also-${productId}`} className="mb-3 font-display text-product-name font-bold">
        {title}
      </h3>
      <RecRail cards={cards} label={title} edge="modal" compact />
    </section>
  )
}
