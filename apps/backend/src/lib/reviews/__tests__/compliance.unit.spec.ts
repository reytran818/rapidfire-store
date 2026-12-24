import { screenReview, screenReviewText, screenTestimonial } from "../compliance"

const rules = (text: string) => screenReviewText(text).violations.map((v) => `${v.severity}:${v.rule}`)

describe("review compliance screening", () => {
  it("passes a plain, factual review", () => {
    const s = screenReview({ title: "Arrived well packed", body: "The jar was sealed and the label matched the listing. Would order again." })
    expect(s).toEqual({ flagged: false, blocked: false, violations: [] })
  })

  it("blocks health claims", () => {
    for (const text of [
      "This really helped my sleep and my pain.",
      "Great for anxiety and stress relief.",
      "It is basically medicine for my insomnia.",
    ]) {
      const s = screenReviewText(text)
      expect(s.blocked).toBe(true)
      expect(s.violations.some((v) => v.rule === "health_claim")).toBe(true)
    }
  })

  it("blocks effect, potency and time-of-day claims", () => {
    expect(rules("Super relaxing, a real body high")).toEqual(expect.arrayContaining(["block:effect_claim"]))
    expect(rules("Way too strong, mild it is not, 28% THC")).toEqual(expect.arrayContaining(["block:potency_claim"]))
    expect(rules("A perfect evening strain")).toEqual(expect.arrayContaining(["block:strain_type_effect"]))
    expect(rules("Great for CBD lovers")).toEqual(expect.arrayContaining(["block:potency_claim"]))
  })

  it("blocks youth appeal and superlatives", () => {
    expect(rules("Tastes like candy, so sweet")).toEqual(expect.arrayContaining(["block:child_appeal"]))
    expect(rules("The best product ever")).toEqual(expect.arrayContaining(["block:superlative"]))
  })

  it("blocks contact details and links", () => {
    for (const text of [
      "Email me at someone@example.com for more",
      "Call 415 555 0100 anytime",
      "Visit www.cheapgreen.com",
      "Find me at shop.example.io today",
      "DM @greenseller for a deal",
    ]) {
      const s = screenReviewText(text)
      expect(s.blocked).toBe(true)
      expect(s.violations.some((v) => v.rule === "contact_info")).toBe(true)
    }
  })

  it("only flags (does not block) price, delivery and ordinary words", () => {
    const price = screenReviewText("Good value for the price")
    expect(price.flagged).toBe(true)
    expect(price.blocked).toBe(false)
    const delivery = screenReviewText("Delivery was quick and the box was neat")
    expect(delivery.flagged).toBe(true)
    expect(delivery.blocked).toBe(false)
    const ordinary = screenReviewText("A great experience with high quality packaging")
    expect(ordinary.blocked).toBe(false)
    expect(ordinary.flagged).toBe(true)
  })

  it("flags quality claims and shouting without blocking", () => {
    const q = screenReviewText("Clean, pure and organic as advertised")
    expect(q.blocked).toBe(false)
    expect(q.violations.every((v) => v.severity === "flag")).toBe(true)
    expect(screenReviewText("I RECEIVED EXACTLY WHAT I ORDERED").violations.some((v) => v.rule === "shouting")).toBe(true)
  })

  it("does not flag a brand it was told about, and de-duplicates repeats", () => {
    const s = screenReviewText("Nerds Rope Nerds Rope", ["Nerds Rope"])
    expect(s.violations).toEqual([])
    const dup = screenReviewText("sleep sleep Sleep")
    expect(dup.violations.filter((v) => v.rule === "health_claim")).toHaveLength(1)
  })

  it("screens the title and the body together", () => {
    expect(screenReview({ title: "Helped my pain", body: "Neutral text about the package." }).blocked).toBe(true)
  })
})

describe("minors, pregnancy, driving and spelled-out contacts", () => {
  const blocks = (t: string, rule: string) => screenReviewText(t).violations.some((v) => v.rule === rule && v.severity === "block")
  const flags = (t: string, rule: string) => screenReviewText(t).violations.some((v) => v.rule === rule && v.severity === "flag")

  it("blocks references to minors and ages under 21", () => {
    for (const t of [
      "My teenage son loves it",
      "bought for my nephew and niece",
      "my daughter tried it",
      "I'm 17 so it was a surprise",
      "17yo here, arrived fast",
      "my 19 y/o cousin",
      "She turned 20 last week",
      "for my 20th birthday",
      "a gift for my kid",
      "underage friends",
    ]) {
      expect(blocks(t, "minor_reference") || blocks(t, "child_appeal")).toBe(true)
    }
    expect(blocks("I'm 21 and the packaging was neat", "minor_reference")).toBe(false)
    expect(blocks("The 25 pack arrived sealed", "minor_reference")).toBe(false)
  })

  it("blocks pregnancy and breastfeeding", () => {
    for (const t of ["safe while pregnant?", "I am breastfeeding and ordered", "second trimester order"]) expect(blocks(t, "pregnancy")).toBe(true)
  })

  it("blocks driving after use", () => {
    for (const t of ["I drove home after", "fine to drive afterwards", "behind the wheel later", "driving to work"]) expect(blocks(t, "driving")).toBe(true)
    expect(blocks("the delivery driver was polite", "driving")).toBe(false)
  })

  it("flags spelled-out contact details", () => {
    for (const t of ["reach me at jane at gmail dot com", "find me on t dot me slash greens", "insta me greenfan", "dm me for more", "visit cheap dot com"]) expect(flags(t, "spelled_contact")).toBe(true)
  })
})

describe("testimonials use the strict screen (advertising rules)", () => {
  const verdict = (quote: string) => screenTestimonial({ quote })

  it("blocks deal, giveaway, free, bogo and delivery claims that a review only flags", () => {
    for (const quote of [
      "Great deal and a free gift in the box, buy one get one!",
      "Giveaway winner here, BOGO every week",
      "Delivered in 20 minutes, same day",
      "Cheap prices and free shipping",
    ]) {
      expect(verdict(quote).blocked).toBe(true)
      expect(screenReviewText(quote).blocked).toBe(false) // a review flags the same text
    }
  })

  it("still passes a plain, factual quote", () => {
    expect(verdict("Everything arrived sealed and the label matched the listing.")).toEqual({ flagged: false, blocked: false, violations: [] })
  })
})
