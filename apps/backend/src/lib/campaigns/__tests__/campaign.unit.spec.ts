import { campaignId, CAMPAIGN_LIMITS, screenCampaign, validateCampaign } from "../campaign"

const good = {
  name: "October news",
  subject: "New on the menu",
  headline: "What is new this month",
  paragraphs: ["We added new products to the menu this month.", "Browse the menu any time."],
  shop_link: true,
}

describe("validateCampaign", () => {
  it("accepts a plain store-news message and trims it", () => {
    const out = validateCampaign({ ...good, name: "  October news ", subject: " New on the menu  " })
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.campaign.name).toBe("October news")
      expect(out.campaign.subject).toBe("New on the menu")
      expect(out.campaign.shop_link).toBe(true)
    }
  })

  it.each([
    ["no name", { name: "" }],
    ["a short name", { name: "ab" }],
    ["no subject", { subject: "   " }],
    ["a long subject", { subject: "x".repeat(CAMPAIGN_LIMITS.subject + 1) }],
    ["a long headline", { headline: "x".repeat(CAMPAIGN_LIMITS.headline + 1) }],
    ["no paragraphs", { paragraphs: [] }],
    ["too many paragraphs", { paragraphs: Array.from({ length: CAMPAIGN_LIMITS.paragraphs + 1 }, () => "text") }],
    ["a long paragraph", { paragraphs: ["x".repeat(CAMPAIGN_LIMITS.paragraph + 1)] }],
    ["a blank paragraph only", { paragraphs: ["   "] }],
    ["a non-array body", { paragraphs: "text" }],
    ["a line break in the subject", { subject: "News\nBcc: someone@example.test" }],
  ])("refuses %s", (_label, patch) => {
    expect(validateCampaign({ ...good, ...patch } as never).ok).toBe(false)
  })

  it("refuses anything that is not an object", () => {
    expect(validateCampaign(null).ok).toBe(false)
    expect(validateCampaign("text").ok).toBe(false)
  })
})

describe("screenCampaign: the advertising rules testimonials use", () => {
  const screen = (patch: Record<string, unknown>) => {
    const v = validateCampaign({ ...good, ...patch })
    if (!v.ok) throw new Error(v.errors.join("; "))
    return screenCampaign(v.campaign)
  }

  it.each([["subject", { subject: "New menu \u{1F33F}" }], ["headline", { headline: "Fresh \u{1F525} arrivals" }], ["body", { paragraphs: ["Stop by \u{1F44B} soon."] }]])("blocks an emoji in the %s", (_n, patch) => {
    const out = screen(patch)
    expect(out.blocked).toBe(true)
    expect(out.violations.some((v) => v.message === "no emoji in advertising")).toBe(true)
  })

  it("lets a plain message through", () => {
    expect(screen({})).toMatchObject({ blocked: false, flagged: false })
  })
  it.each([
    ["a price claim", "Everything is 20% off this weekend."],
    ["a deal claim", "Buy one get one free on all pre-rolls."],
    ["an effect claim", "Relax and unwind with our newest flower."],
    ["a health claim", "Helps with pain and anxiety."],
    ["potency talk", "Now with 30% THC."],
    ["a contact detail", "Write to owner@example.test for details."],
    ["a link", "See https://example.test/sale for more."],
    ["a delivery promise", "Free delivery in 30 minutes."],
  ])("blocks %s anywhere in the message", (_label, text) => {
    expect(screen({ paragraphs: [text] }).blocked).toBe(true)
    expect(screen({ subject: text.slice(0, 80) }).blocked).toBe(true)
    expect(screen({ headline: text.slice(0, 80) }).blocked).toBe(true)
  })
})

describe("campaignId", () => {
  it("depends on the name only, so the same campaign keeps one identity", () => {
    const a = validateCampaign(good)
    const b = validateCampaign({ ...good, subject: "A different subject" })
    const c = validateCampaign({ ...good, name: "November news" })
    if (!a.ok || !b.ok || !c.ok) throw new Error("fixture")
    expect(campaignId(a.campaign)).toBe(campaignId(b.campaign))
    expect(campaignId(a.campaign)).not.toBe(campaignId(c.campaign))
    expect(campaignId(a.campaign)).toMatch(/^[0-9a-f]{16}$/)
  })
  it("ignores case and spacing in the name", () => {
    const a = validateCampaign({ ...good, name: "October  News" })
    const b = validateCampaign({ ...good, name: "october news" })
    if (!a.ok || !b.ok) throw new Error("fixture")
    expect(campaignId(a.campaign)).toBe(campaignId(b.campaign))
  })
})
