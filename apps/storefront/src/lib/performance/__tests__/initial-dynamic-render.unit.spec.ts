import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ProductReviews } from "@lib/data/reviews"
import RecSection from "@modules/personal/rec-section"
import ReviewsSection from "@modules/reviews/reviews-section"

// Keep the real deferred wrappers and section conditions. Replace next/dynamic's
// browser machinery so this unit test can observe which chunks need rendering.
jest.mock("next/dynamic", () => ({
  __esModule: true,
  default: () => (props: { cards?: unknown[]; reviewId?: string }) => {
    return createElement("span", {
      "data-initial-dynamic": props.cards ? "recommendations" : props.reviewId ? "report" : "other",
    })
  },
}))
jest.mock("@modules/reviews/deferred-review-form", () => ({ __esModule: true, default: () => null }))

describe("populated first-render dynamic surfaces", () => {
  it("renders the recommendation dynamic boundary only when cards exist", () => {
    const props = { id: "fixture", title: "Recommendations", cards: [] }
    expect(renderToStaticMarkup(createElement(RecSection, props))).toBe("")
    // The section only passes card data through; no product facts are needed here.
    const populated = { ...props, cards: [{}] } as Parameters<typeof RecSection>[0]
    expect(renderToStaticMarkup(createElement(RecSection, populated)))
      .toContain('data-initial-dynamic="recommendations"')
  })

  it("renders report dynamic boundaries on the first render of nonempty reviews", () => {
    const props = {
      productId: "product-fixture",
      productName: "Fixture",
      data: { summary: { count: 0, average: null, histogram: [0, 0, 0, 0, 0] }, reviews: [] } as ProductReviews,
    }
    expect(renderToStaticMarkup(createElement(ReviewsSection, props)))
      .not.toContain('data-initial-dynamic="report"')
    const populated = {
      ...props,
      data: {
        summary: { count: 1, average: 4, histogram: [0, 0, 0, 1, 0] },
        reviews: [{ id: "review-fixture", rating: 4, title: null, body: "Fixture", display_name: "Fixture", created_at: "2026-01-01T00:00:00Z", edited: false }],
      } as ProductReviews,
    }
    expect(renderToStaticMarkup(createElement(ReviewsSection, populated)))
      .toContain('data-initial-dynamic="report"')
  })
})
