import { CatalogItem, listCatalogSlice } from "@lib/data/catalog"
import { HttpTypes } from "@medusajs/types"
import MenuSection from "../menu-section"
import { withinRailBudget } from "@lib/util/rail-budget"

type RelatedProductsProps = {
  product: HttpTypes.StoreProduct
  countryCode: string
  strain: string | null
  brandSlug: string | null
}

/** Same category first, ranked by shared brand and strain type. */
export default async function RelatedProducts({
  product,
  countryCode,
  strain,
  brandSlug,
}: RelatedProductsProps) {
  const categories = (
    product as HttpTypes.StoreProduct & {
      categories?: { id: string; handle: string; name: string }[] | null
    }
  ).categories
  const category = categories?.[0]

  // The newest products of the same category, one capped page; the count is the category total. A read slower than the
  // rail budget renders the rail empty instead of holding a first product page render (lib/util/rail-budget.ts).
  const { items: pool, count } = await withinRailBudget(
    listCatalogSlice(countryCode, { categoryId: category?.id, limit: 60 }),
    { items: [] as CatalogItem[], count: 0 }
  )

  const score = (item: CatalogItem) =>
    (brandSlug && item.brandSlug === brandSlug ? 3 : 0) +
    (strain && item.strain === strain ? 2 : 0)

  const related = pool
    .filter((item) => item.id !== product.id && !item.soldOut && item.thumbnail)
    .sort((a, b) => score(b) - score(a))
    .slice(0, 12)

  return (
    <MenuSection
      title="You might also like"
      subtitle={category ? `More from ${category.name}.` : "More from the menu."}
      href={category ? `/categories/${category.handle}` : "/store"}
      count={count}
      items={related}
    />
  )
}
