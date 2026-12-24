import "server-only"

import { sdk } from "@lib/config"
import { keepBriefly } from "@lib/util/keep-briefly"

// Approved product reviews and staff-chosen testimonials, read from Medusa (public routes, nothing personal).
// Cached for a minute and tagged, so an approval in the admin shows on the page within about a minute; a failed or
// slow backend simply means no reviews section (never an error page): each call gives up after REVIEW_TIMEOUT_MS,
// and the pages render the result inside Suspense so the rest of the HTML never waits for it.
export const REVIEW_TIMEOUT_MS = 1500

export type PublicReview = {
  id: string
  /** Staff removed words under the posting rules. */
  edited?: boolean
  rating: number
  title: string | null
  body: string
  display_name: string
  created_at: string
}

export type ReviewSummary = {
  count: number
  average: number | null
  histogram: [number, number, number, number, number]
}

export type ProductReviews = { summary: ReviewSummary; reviews: PublicReview[] }

export const EMPTY_REVIEWS: ProductReviews = {
  summary: { count: 0, average: null, histogram: [0, 0, 0, 0, 0] },
  reviews: [],
}

export async function getProductReviews(productId: string, limit = 10): Promise<ProductReviews> {
  try {
    const data = await sdk.client.fetch<ProductReviews>("/store/reviews", {
      method: "GET",
      query: { product_id: productId, limit },
      next: { revalidate: 60, tags: ["reviews", `reviews-${productId}`] },
      cache: "force-cache",
      signal: AbortSignal.timeout(REVIEW_TIMEOUT_MS),
    })
    return { summary: data.summary ?? EMPTY_REVIEWS.summary, reviews: data.reviews ?? [] }
  } catch {
    // A page rendered without its reviews is kept 15 s, not its 5 minutes (keep-briefly.ts).
    await keepBriefly("reviews", { bounded: true })
    return EMPTY_REVIEWS
  }
}

export type Testimonial = { id: string; quote: string; author_name: string }

export async function listTestimonials(): Promise<Testimonial[]> {
  try {
    const data = await sdk.client.fetch<{ testimonials: Testimonial[] }>("/store/testimonials", {
      method: "GET",
      next: { revalidate: 60, tags: ["testimonials"] },
      cache: "force-cache",
      signal: AbortSignal.timeout(REVIEW_TIMEOUT_MS),
    })
    return data.testimonials ?? []
  } catch {
    await keepBriefly("testimonials", { bounded: true })
    return []
  }
}
