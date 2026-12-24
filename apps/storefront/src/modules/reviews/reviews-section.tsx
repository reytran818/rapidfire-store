import type { ProductReviews } from "@lib/data/reviews"
import ReportButton from "./deferred-report-button"
import ReviewForm from "./deferred-review-form"
import Stars from "./stars"

const date = (iso: string) => new Date(iso).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" })

/**
 * Reviews on the product page: aggregate rating and the approved reviews. Only approved reviews exist here (the API
 * never returns anything else). A reviewer is shown as first name and last initial. Empty states are plain: the
 * section is kept when there are no reviews so the form has a home.
 */
export default function ReviewsSection({
  productId,
  productName,
  data,
}: {
  productId: string
  productName: string
  data: ProductReviews
}) {
  const { summary, reviews } = data
  return (
    <section aria-labelledby="reviews-heading" className="rf-product-reviews content-container mb-[var(--rf-section-mb)] mt-[var(--rf-section-mt)]" data-testid="reviews">
      <h2 id="reviews-heading" className="font-display text-section-title font-medium">
        Reviews
      </h2>

      {summary.count > 0 && summary.average !== null ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="reviews-summary">
          <p className="font-display text-product-name font-bold">{summary.average.toFixed(1)}</p>
          <Stars value={summary.average} size={22} label={`${summary.average.toFixed(1)} out of 5 stars`} />
          <p className="text-prose text-fg-muted">
            {summary.count} {summary.count === 1 ? "review" : "reviews"}
          </p>
        </div>
      ) : (
        <p className="mt-2 text-prose text-fg-muted">No reviews yet.</p>
      )}

      {reviews.length > 0 && (
        <ul className="mt-5 flex max-w-3xl flex-col divide-y divide-hairline" data-testid="review-list">
          {reviews.map((r) => (
            <li key={r.id} className="flex flex-col gap-2 py-4 first:pt-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Stars value={r.rating} size={16} />
                {r.title ? <p className="font-display text-body font-bold">{r.title}</p> : null}
              </div>
              <p className="whitespace-pre-line text-prose">{r.body}</p>
              {r.edited ? <p className="text-note text-fg-muted">Edited by Rapid Fire for our posting rules.</p> : null}
              <div className="flex flex-wrap items-center justify-between gap-2 text-note text-fg-muted">
                <p>
                  {r.display_name} · Verified purchase · <time dateTime={r.created_at}>{date(r.created_at)}</time>
                </p>
                <ReportButton reviewId={r.id} />
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-6">
        <ReviewForm productId={productId} productName={productName} />
        <p className="mt-3 max-w-xl text-note text-fg-muted">
          Reviews are written by customers who bought and paid for the product, and our team reads each one before it appears.
        </p>
      </div>
    </section>
  )
}
