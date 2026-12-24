import { screenTestimonial, type ReviewScreening } from "../reviews/compliance"

// Deal titles and descriptions are shown to shoppers on the Deals page, so they are advertising: the same strict screen
// testimonials use (health, effect, potency, youth appeal, price and deal claims, delivery promises, contact details and
// links all block). It is a screen, never a clearance; counsel owns promotional wording. The brand name is masked.

export function screenDealText(input: { title: string; description?: string | null }): ReviewScreening {
  return screenTestimonial({ quote: [input.title, input.description].filter(Boolean).join(". ") }, ["Rapid Fire"])
}

/** The findings as plain sentences for an error message. */
export function describeBlocks(screening: ReviewScreening): string {
  return screening.violations
    .filter((v) => v.severity === "block")
    .map((v) => `"${v.match}" (${v.message})`)
    .join("; ")
}
