import { SHIPPING_TIERS, usd } from "./facts"
import type { LEGAL_SLUGS } from "./legal-slugs"
import { type Block, type Section, link, p, placeholder } from "./placeholder"

// Legal pages (parity C5). The STRUCTURE is ready; the TEXT is counsel's. Every section below holds a placeholder
// block until counsel supplies the words. Nothing here is legal advice and no sentence is copied from the old app or
// another store. Where the system itself establishes a fact (the shipping price tiers, how the privacy choice
// works) it is stated as a fact block next to the placeholder, for counsel to review, not as a legal promise.

export type LegalPage = {
  slug: (typeof LEGAL_SLUGS)[number]
  label: string
  /** One line under the title; a fact about the page, not legal text. */
  intro: string
}

export const LEGAL_PAGES: LegalPage[] = [
  { slug: "terms", label: "Terms of service", intro: "The terms that apply when you use this site and place an order." },
  { slug: "privacy", label: "Privacy policy", intro: "What personal information is collected, why, and the choices you have." },
  { slug: "shipping-returns", label: "Shipping and returns", intro: "How orders ship and what happens if something is wrong." },
  { slug: "age-policy", label: "Age verification policy", intro: "Who may order and how age is checked." },
]

const counsel = (what: string) => placeholder(`Counsel: ${what}`)

export type PrivacyFacts = {
  /** Which switches the running site has on; generated from the tracking configuration. */
  consentMode: "off" | "notice" | "opt-out"
  firstPartyCounting: boolean
  fingerprint: boolean
  ga4: boolean
  meta: boolean
  tiktok: boolean
  clarity: boolean
}

const join = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`)

/**
 * What the privacy choice does, stated from the code (src/lib/tracking): ONLY in opt-out mode does Global Privacy
 * Control or the footer "Do Not Sell or Share" choice act, and it stops GA4, Meta, TikTok and the fingerprint. First-party
 * counting and (masked) Clarity continue. In off and notice mode nothing acts on the signal, so no promise is made:
 * counsel supplies the wording. With tracking off nothing is collected and the footer shows no control, so the copy
 * names neither the control nor a signal.
 */
export function privacyChoiceBlocks(f: PrivacyFacts | undefined): { running: Block[]; choice: Block[] } {
  const on: string[] = []
  if (f?.firstPartyCounting) on.push("first-party counting of visits and pages")
  if (f?.fingerprint) on.push("a device identifier used to recognise a returning browser")
  if (f?.ga4) on.push("Google Analytics")
  if (f?.meta) on.push("Meta Pixel")
  if (f?.tiktok) on.push("TikTok Pixel")
  if (f?.clarity) on.push("Microsoft Clarity session recording (inputs masked)")
  const running = [
    p(
      on.length
        ? `Generated from the site's settings (counsel to review): ${join(on)}.`
        : "Generated from the site's settings (counsel to review): no analytics, advertising or device-identifier tools are switched on."
    ),
  ]
  const mode = f?.consentMode ?? "opt-out"
  // Tracking off (firstPartyCounting is exactly that switch): nothing is collected, no notice or footer control renders
  // (TrackingBoot, showsPrivacyChoice) and no signal is acted on, in EVERY mode. The served page always passes the facts;
  // without them (the sitemap's placeholder check) the code-default copy stays.
  if (f && !f.firstPartyCounting) {
    if (mode === "off") running.push(p("No consent banner is shown."))
    running.push(p("Nothing is collected while tracking is switched off, so there is no opt-out choice to make."))
    return { running, choice: [] }
  }
  if (mode === "off") running.push(p("No consent banner is shown."))
  if (mode === "notice") running.push(p("A notice explains what is collected when you arrive."))
  if (mode !== "opt-out") {
    return {
      running,
      choice: [
        counsel(
          "this site does not currently act on a Global Privacy Control signal or an opt-out choice in its present setting. Counsel decides what the policy says and whether the setting must change before launch."
        ),
      ],
    }
  }
  const stops = [f?.ga4 && "Google Analytics", f?.meta && "Meta Pixel", f?.tiktok && "TikTok Pixel", f?.fingerprint && "the device identifier"].filter(
    (x): x is string => !!x
  )
  const continues = [f?.firstPartyCounting && "first-party counting of visits and pages", f?.clarity && "Microsoft Clarity session recording (inputs masked)"].filter(
    (x): x is string => !!x
  )
  running.push(
    p(
      `Your browser's Global Privacy Control signal, or the Do Not Sell or Share My Personal Information choice in the footer, stops ${stops.length ? join(stops) : "the advertising and analytics tags and the device identifier (none of which are switched on at present)"}.${continues.length ? ` ${join(continues).replace(/^./, (c) => c.toUpperCase())} continue${continues.length === 1 ? "s" : ""}.` : ""}`
    )
  )
  return {
    running,
    choice: [
      p("You can use the Do Not Sell or Share My Personal Information link in the footer, or send a Global Privacy Control signal from your browser."),
      counsel("whether the business sells or shares personal information as the CPRA defines those terms, and the opt-out right."),
    ],
  }
}

export function legalSections(slug: string, facts?: PrivacyFacts): Section[] | null {
  switch (slug) {
    case "terms":
      return [
        { id: "last-updated", heading: "Effective date", blocks: [counsel("effective date and version.")] },
        { id: "eligibility", heading: "Who may use the site and order", blocks: [counsel("eligibility, including the requirement to be 21 or older (see the age policy)."), link("/legal/age-policy", "Age verification policy")] },
        { id: "account", heading: "Your account", blocks: [counsel("account security and responsibilities.")] },
        { id: "orders", heading: "Orders, prices and payment", blocks: [counsel("order acceptance, pricing errors, taxes, and payment methods offered at checkout.")] },
        { id: "shipping", heading: "Shipping and delivery", blocks: [counsel("delivery terms."), link("/legal/shipping-returns", "Shipping and returns")] },
        { id: "returns", heading: "Returns and refunds", blocks: [counsel("returns and refunds.")] },
        { id: "conduct", heading: "Acceptable use", blocks: [counsel("prohibited conduct, including resale and orders on behalf of anyone under 21.")] },
        { id: "reviews", heading: "Reviews and user content", blocks: [counsel("licence to reviews you submit, moderation, and content rules.")] },
        { id: "ip", heading: "Intellectual property", blocks: [counsel("ownership of site content and brands.")] },
        { id: "disclaimers", heading: "Disclaimers and limits of liability", blocks: [counsel("California cannabis disclaimers, warranties, and limits of liability.")] },
        { id: "law", heading: "Governing law and disputes", blocks: [counsel("governing law, venue and dispute process.")] },
        { id: "changes", heading: "Changes to these terms", blocks: [counsel("how changes are announced.")] },
        { id: "contact", heading: "Contact", blocks: [counsel("legal contact name and address.")] },
      ]
    case "privacy": {
      const { running, choice } = privacyChoiceBlocks(facts)
      return [
        { id: "last-updated", heading: "Effective date", blocks: [counsel("effective date and version.")] },
        { id: "collect", heading: "Information we collect", blocks: [counsel("categories of personal information collected in the last 12 months, in the CPRA categories (identifiers, commercial information, internet activity, geolocation, sensitive personal information).")] },
        {
          id: "running",
          heading: "What this site currently runs",
          blocks: running,
        },
        { id: "sources", heading: "Where it comes from", blocks: [counsel("sources of personal information.")] },
        { id: "use", heading: "How we use it", blocks: [counsel("business and commercial purposes.")] },
        { id: "disclosure", heading: "Who we disclose it to", blocks: [counsel("service providers and categories of third parties, including payment processors.")] },
        {
          id: "do-not-sell-or-share",
          heading: "Do Not Sell or Share My Personal Information",
          blocks: [counsel("how the opt-out right is exercised."), ...choice],
        },
        { id: "sensitive", heading: "Sensitive personal information", blocks: [counsel("use of sensitive personal information and the right to limit it.")] },
        { id: "retention", heading: "How long we keep it", blocks: [counsel("retention periods by category.")] },
        { id: "rights", heading: "Your California privacy rights", blocks: [counsel("rights to know, delete, correct, opt out of sale or sharing, limit use of sensitive information, and non-discrimination.")] },
        { id: "requests", heading: "How to make a request", blocks: [counsel("request channels, verification, and authorised agents.")] },
        { id: "age", heading: "People under 21", blocks: [counsel("statement on under-21 visitors and information about them.")] },
        { id: "security", heading: "Security", blocks: [counsel("security statement.")] },
        { id: "changes", heading: "Changes to this policy", blocks: [counsel("how changes are announced.")] },
        { id: "contact", heading: "Contact", blocks: [counsel("privacy contact name, address and email.")] },
      ]
    }
    case "shipping-returns":
      return [
        { id: "last-updated", heading: "Effective date", blocks: [counsel("effective date.")] },
        {
          id: "shipping-cost",
          heading: "Shipping cost",
          blocks: [
            p(
              `Standard shipping is ${usd(SHIPPING_TIERS.standardFee)} on orders under ${usd(SHIPPING_TIERS.reducedFrom)}, ${usd(SHIPPING_TIERS.reducedFee)} from ${usd(SHIPPING_TIERS.reducedFrom)}, and free from ${usd(SHIPPING_TIERS.freeFrom)}. The bag and checkout show the cost before you pay.`
            ),
          ],
        },
        { id: "areas", heading: "Where we deliver", blocks: [counsel("delivery areas.")] },
        { id: "times", heading: "Delivery times and age check on delivery", blocks: [counsel("delivery windows and the identity and age check at the door.")] },
        { id: "cancellation", heading: "Cancelling an order", blocks: [counsel("cancellation rules, including unpaid Cash App orders, which are cancelled automatically when the payment deadline passes.")] },
        { id: "returns", heading: "Returns and refunds", blocks: [counsel("returns policy for cannabis products, refunds and store credit.")] },
        { id: "problems", heading: "Damaged, missing or incorrect items", blocks: [counsel("how to report a problem and what we do.")] },
        { id: "contact", heading: "Contact", blocks: [counsel("who to contact.")] },
      ]
    case "age-policy":
      return [
        { id: "last-updated", heading: "Effective date", blocks: [counsel("effective date.")] },
        {
          id: "rule",
          heading: "21 and older only",
          blocks: [
            p("You must be 21 or older to order. The site asks for your age when you arrive, and you confirm that you are 21 or older again at checkout. An order cannot be placed without that confirmation."),
            counsel("the legal basis and wording of the age requirement."),
          ],
        },
        { id: "delivery-check", heading: "Identity check at delivery", blocks: [counsel("what is checked at the door and what happens if the recipient cannot show valid ID.")] },
        { id: "under-21", heading: "If someone under 21 orders", blocks: [counsel("cancellation, reporting and record keeping.")] },
        { id: "contact", heading: "Contact", blocks: [counsel("who to contact.")] },
      ]
    default:
      return null
  }
}
