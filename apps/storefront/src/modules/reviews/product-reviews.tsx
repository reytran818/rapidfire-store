import { getProductReviews } from "@lib/data/reviews"
import { productLd, type LdVariant } from "@lib/seo/json-ld"
import JsonLd from "@modules/seo/json-ld"
import ReviewsSection from "./reviews-section"

/**
 * The reviews section and the product's JSON-LD (whose rating comes from the same approved reviews), fetched with a
 * short timeout. The product page renders this inside Suspense, so a slow or down backend never holds back the page:
 * the HTML streams and, on failure, shows no rating and an empty reviews section.
 */
export default async function ProductReviews({
  productId,
  path,
  detail,
}: {
  productId: string
  path: string
  detail: {
    title: string
    description: string | null
    images: { url: string }[]
    brand: string | null
    category: { name: string } | null
    currency: string
    variants: (LdVariant & { label: string })[]
  }
}) {
  const reviews = await getProductReviews(productId)
  return (
    <>
      {/* Price in the JSON-LD is the charged (calculated) price of each size; the rating exists only for approved reviews. */}
      <JsonLd
        data={productLd({
          path,
          name: detail.title,
          description: detail.description,
          images: detail.images.map((i) => i.url),
          brand: detail.brand,
          category: detail.category?.name ?? null,
          currency: detail.currency,
          variants: detail.variants.map((v) => ({ id: v.id, label: v.label, price: v.price, purchasable: v.purchasable })),
          reviews: { count: reviews.summary.count, average: reviews.summary.average, items: reviews.reviews },
        })}
      />
      <ReviewsSection productId={productId} productName={detail.title} data={reviews} />
    </>
  )
}
