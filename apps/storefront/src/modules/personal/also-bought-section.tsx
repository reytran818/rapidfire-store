import { getAlsoBoughtForPage } from "@lib/data/also-bought-server"
import RecSection from "./rec-section"
import { alsoBoughtHeading } from "@lib/util/also-bought-heading"
import { withinRailBudget } from "@lib/util/rail-budget"

/**
 * "Customers also bought" on the product page, cached by Next under the invalidated recommendations tag. Server only:
 * the read is bounded by the render deadline even on a stale revalidation (lib/data/also-bought-server.ts); a slow or
 * failed read renders the empty rail, and so does a read slower than the rail budget (lib/util/rail-budget.ts), which
 * would otherwise hold a first product page render.
 */
export default async function AlsoBoughtSection({
  productId,
}: {
  productId: string
}) {
  const cards = await withinRailBudget(getAlsoBoughtForPage(productId, 12, { failLoudly: true }), [])
  const { title, subtitle } = alsoBoughtHeading(cards)
  return (
    <RecSection
      id="also-bought"
      title={title}
      subtitle={subtitle}
      cards={cards}
    />
  )
}
