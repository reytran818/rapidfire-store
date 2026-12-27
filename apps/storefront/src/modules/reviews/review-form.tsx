"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"

import { getReviewEligibility, submitReview, type ReviewEligibility } from "@lib/data/review-actions"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import { useEffect, useRef, useState } from "react"

const BODY_MAX = 1500

/**
 * The "Write a review" area of a product page. The page itself is not personal, so the form works out for itself,
 * once it scrolls near, whether the signed-in customer has a paid order for this product (the backend decides; the
 * answer is never cached). Signed-out visitors and customers without a qualifying order get one plain sentence;
 * nothing else about reviewing is offered.
 */
export default function ReviewForm({ productId, productName }: { productId: string; productName: string }) {
  const requests = useRequestGeneration([productId])
  const rootRef = useRef<HTMLDivElement>(null)
  const [elig, setElig] = useState<ReviewEligibility | null>(null)
  const [open, setOpen] = useState(false)
  const [state, action] = useCurrentActionState(withClientFallback(submitReview, { ok: false, message: "We could not save your review. Please try again." }), null, [productId])
  const [length, setLength] = useState(0)

  useEffect(() => {
    const current = requests.begin()
    const node = rootRef.current
    if (!node) return
    let done = false
    const load = () => {
      if (done) return
      done = true
      void getReviewEligibility(productId).then(result => { if (current()) setElig(result) }).catch(() => { if (current()) setElig({ signedIn: false, eligible: false, reason: "error", existingStatus: null }) })
    }
    if (typeof IntersectionObserver === "undefined") {
      load()
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect()
          load()
        }
      },
      { rootMargin: "400px" }
    )
    io.observe(node)
    return () => io.disconnect()
  }, [productId, requests])

  let content: React.ReactNode = null
  if (state?.ok) {
    content = (
      <p className="rounded-tile border border-hairline bg-panel p-4 text-body" role="status" data-testid="review-submitted">
        {state.message}
      </p>
    )
  } else if (elig) {
    if (elig.existingStatus === "pending") {
      content = <p className="text-body text-fg-muted">Your review of this product is waiting to be read by our team.</p>
    } else if (elig.existingStatus) {
      content = <p className="text-body text-fg-muted">You have already reviewed this product.</p>
    } else if (elig.reason === "error") {
      content = <p role="alert" className="text-body text-danger">We couldn’t check if you can review this product. Refresh this page.</p>
    } else if (elig.reason === "signed_out") {
      content = (
        <p className="text-body text-fg-muted">
          Bought this product?{" "}
          <LocalizedClientLink href="/account" className="font-bold text-fg underline underline-offset-4">
            Sign in
          </LocalizedClientLink>{" "}
          to write a review.
        </p>
      )
    } else if (!elig.eligible) {
      content = <p className="text-body text-fg-muted">Only customers who bought this product can review it.</p>
    } else if (!open) {
      content = (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="min-h-btn-md rounded-btn border border-hairline-strong bg-panel px-5 font-display text-body font-bold text-fg hover:bg-panel-raised"
          data-testid="write-review"
        >
          Write a review
        </button>
      )
    } else {
      content = (
        <form action={action} ref={keepEntries} className="flex max-w-xl flex-col gap-4" data-testid="review-form">
          <input type="hidden" name="product_id" value={productId} />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-body font-bold">Your rating of {productName}</legend>
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map((n) => (
                <label key={n} className="relative">
                  <input type="radio" name="rating" value={n} required className="peer sr-only" />
                  <span className="flex size-11 cursor-pointer items-center justify-center rounded-btn border border-hairline-strong font-display text-body font-bold text-fg peer-checked:border-hairline-strong peer-checked:bg-fg peer-checked:text-canvas peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand">
                    {n}
                    <span className="sr-only"> out of 5 stars</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex flex-col gap-1 text-body">
            <span className="font-bold">Title (optional)</span>
            <input name="title" maxLength={80} className="min-h-11 rounded-btn border border-hairline-strong bg-canvas px-3 text-fg" />
          </label>
          <label className="flex flex-col gap-1 text-body">
            <span className="font-bold">Your review</span>
            <textarea
              name="body"
              required
              minLength={10}
              maxLength={BODY_MAX}
              rows={5}
              onChange={(e) => setLength(e.target.value.length)}
              aria-describedby="review-hint"
              className="rounded-btn border border-hairline-strong bg-canvas p-3 text-fg"
            />
            <span id="review-hint" className="text-note text-fg-muted">
              Describe the product and your order, not how it affects you. Reviews that make health or effect claims, or contain contact
              details, are not published as written. {length}/{BODY_MAX}
            </span>
          </label>
          <fieldset className="flex flex-col gap-2 rounded-tile border border-hairline bg-panel p-3 text-body">
            <legend className="px-1 font-bold">How your name appears</legend>
            <p className="text-fg-muted">
              {elig?.displayName && elig.displayName !== "Verified customer"
                ? `Your first name and last initial (${elig.displayName}) will be shown next to this review of a cannabis purchase.`
                : "This review will be shown as Verified customer."}
            </p>
            {elig?.displayName && elig.displayName !== "Verified customer" ? (
              <label className="flex min-h-[44px] items-center gap-3">
                <input type="checkbox" name="anonymous" className="size-5" />
                <span>Post as &ldquo;Verified customer&rdquo; instead</span>
              </label>
            ) : null}
          </fieldset>
          {/* Honeypot: people never see or fill this. */}
          <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
            <label>
              Company
              <input name="company" tabIndex={-1} autoComplete="off" />
            </label>
          </div>
          {state && !state.ok ? (
            <p className="text-body text-danger" role="alert">
              {state.message}
            </p>
          ) : null}
          <div className="flex gap-3">
            <SubmitButton data-testid="review-submit">Submit review</SubmitButton>
            <button type="button" onClick={() => setOpen(false)} className="min-h-btn-md px-3 text-body text-fg-muted underline underline-offset-4">
              Cancel
            </button>
          </div>
        </form>
      )
    }
  }

  return (
    <div ref={rootRef} className="min-h-[44px]" aria-live="polite">
      {content}
    </div>
  )
}
