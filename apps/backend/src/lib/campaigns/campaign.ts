import { createHash } from "node:crypto"
import { screenTestimonial, type ReviewScreening } from "../reviews/compliance"

// The one campaign shape ("store news"): a name, a subject, a headline, a few plain paragraphs and an optional link to
// the shop. Staff-written text is ADVERTISING, so it is screened with the strict rules testimonials use (health, effect,
// potency, youth appeal, price and deal talk, delivery promises, contact details and links all block) before it can be
// previewed as sendable, tested or sent. The screen is a safety net, never a clearance: counsel owns promotional wording
// (owner question E4), and nothing is sent until the staff switch is on.

const EMOJI = /\p{Extended_Pictographic}/u

export const CAMPAIGN_LIMITS = {
  name: 60,
  nameMin: 3,
  subject: 90,
  headline: 80,
  paragraphs: 6,
  paragraph: 600,
} as const

export type Campaign = {
  /** Staff label; the campaign's identity (one name = one campaign = at most one email per recipient). */
  name: string
  subject: string
  headline: string
  paragraphs: string[]
  /** Adds a "Visit the shop" button to the store's own shop page. */
  shop_link: boolean
}

export type CampaignValidation = { ok: true; campaign: Campaign } | { ok: false; errors: string[] }

// A line break in a subject is how header injection starts; control characters have no place in any field.
// eslint-disable-next-line no-control-regex
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f\\u2028\\u2029]")

function oneLine(value: unknown): string | null {
  return typeof value === "string" ? value.trim() : null
}

export function validateCampaign(body: unknown): CampaignValidation {
  const input = (body && typeof body === "object" && !Array.isArray(body) ? body : null) as Record<string, unknown> | null
  if (!input) {
    return { ok: false, errors: ["the campaign must be an object"] }
  }
  const errors: string[] = []
  const name = oneLine(input.name)
  const subject = oneLine(input.subject)
  const headline = oneLine(input.headline)

  if (name === null || name.length < CAMPAIGN_LIMITS.nameMin || name.length > CAMPAIGN_LIMITS.name || CONTROL.test(name)) {
    errors.push(`name must be ${CAMPAIGN_LIMITS.nameMin} to ${CAMPAIGN_LIMITS.name} characters on one line`)
  }
  if (subject === null || !subject || subject.length > CAMPAIGN_LIMITS.subject || CONTROL.test(subject)) {
    errors.push(`subject must be 1 to ${CAMPAIGN_LIMITS.subject} characters on one line`)
  }
  if (headline === null || !headline || headline.length > CAMPAIGN_LIMITS.headline || CONTROL.test(headline)) {
    errors.push(`headline must be 1 to ${CAMPAIGN_LIMITS.headline} characters on one line`)
  }

  let paragraphs: string[] = []
  if (!Array.isArray(input.paragraphs)) {
    errors.push("paragraphs must be a list of text")
  } else {
    paragraphs = input.paragraphs.map((p) => (typeof p === "string" ? p.trim() : "")).filter(Boolean)
    if (input.paragraphs.some((p) => typeof p !== "string")) {
      errors.push("every paragraph must be text")
    }
    if (paragraphs.length === 0) {
      errors.push("write at least one paragraph")
    }
    if (paragraphs.length > CAMPAIGN_LIMITS.paragraphs) {
      errors.push(`at most ${CAMPAIGN_LIMITS.paragraphs} paragraphs`)
    }
    if (paragraphs.some((p) => p.length > CAMPAIGN_LIMITS.paragraph)) {
      errors.push(`a paragraph can be at most ${CAMPAIGN_LIMITS.paragraph} characters`)
    }
    // Paragraphs may hold line breaks (a plain message), but no other control characters.
    // eslint-disable-next-line no-control-regex
    if (paragraphs.some((p) => /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(p))) {
      errors.push("paragraphs hold plain text only")
    }
  }
  if (input.shop_link !== undefined && typeof input.shop_link !== "boolean") {
    errors.push("shop_link must be true or false")
  }
  if (errors.length) {
    return { ok: false, errors }
  }
  return {
    ok: true,
    campaign: {
      name: name as string,
      subject: subject as string,
      headline: headline as string,
      paragraphs,
      shop_link: input.shop_link === true,
    },
  }
}

/** The advertising screen over every word staff wrote. The brand name itself is masked, not judged. */
export function screenCampaign(campaign: Campaign): ReviewScreening {
  const text = [campaign.subject, campaign.headline, ...campaign.paragraphs].join(". ")
  const screening = screenTestimonial({ quote: text }, ["Rapid Fire"])
  // Emoji are youth-appeal and spam signals: refused anywhere in the subject, headline or body.
  const emoji = text.match(EMOJI)
  if (!emoji) {
    return screening
  }
  return {
    ...screening,
    flagged: true,
    blocked: true,
    violations: [...screening.violations, { rule: "child_appeal", severity: "block", match: emoji[0], message: "no emoji in advertising" } as ReviewScreening["violations"][number]],
  }
}

/** Stable identity from the NAME only (case and spacing ignored), so re-sending a campaign never mails anyone twice. */
export function campaignId(campaign: Pick<Campaign, "name">): string {
  const normal = campaign.name.toLowerCase().replace(/\s+/g, " ").trim()
  return createHash("sha256").update(`rapidfire-campaign:${normal}`).digest("hex").slice(0, 16)
}
