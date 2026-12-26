import { type ContactInfo } from "./contact"
import { SHIPPING_TIERS, usd, type PaymentKind } from "./facts"
import { type Block, hasPlaceholder, link, list, p, placeholder } from "./placeholder"

// Help / FAQ (parity M5). Every answer is a fact the store's own code establishes; anything the owner must decide
// or supply (delivery areas and times, returns, hours) is a placeholder, shown as a visible PLACEHOLDER box and left
// out of the FAQPage structured data. Questions about features appear only when the feature is on.

export type FaqFeatures = {
  /** Payment methods the region has enabled (from the store's payment providers). */
  payments: PaymentKind[]
  /** Coins the crypto checkout currently accepts, e.g. "BTC on Bitcoin" (from /store/crypto/options); empty when none are configured. */
  cryptoOptions?: string[]
  affiliateAccepting: boolean
  rewards: boolean
  /** Order minimum in dollars; 0 = none. */
  orderMinimum: number
  contact: ContactInfo
}

export type FaqItem = { id: string; question: string; blocks: Block[] }
export type FaqGroup = { id: string; heading: string; items: FaqItem[] }

const PAYMENT_LINE: Record<PaymentKind, string> = {
  card: "Card: you finish on a hosted payment page; we never see or store your card number.",
  crypto: "Crypto: a quote for an exact amount to send.",
  cashapp: "Cash App: you send the exact amount to our Cash App name with a short reference in the note.",
}

export function buildFaq(f: FaqFeatures): FaqGroup[] {
  const ordering: FaqItem[] = [
    {
      id: "age",
      question: "Who can order?",
      blocks: [
        p(
          "You must be 21 or older. The site asks for your age when you arrive, and you confirm it again at checkout before an order can be placed."
        ),
      ],
    },
    {
      id: "account",
      question: "Do I need an account?",
      blocks: [
        p(
          "No, you can check out as a guest. An account lets you see your past orders and order the same items again in a few taps."
        ),
      ],
    },
    {
      id: "guest-order",
      question: "I ordered as a guest. Where is my order?",
      blocks: [
        p("Enter the order number from your confirmation email and the email address you ordered with."),
        link("/order/lookup", "Find your order"),
      ],
    },
    {
      id: "old-account",
      question: "I ordered from your previous website. How do I get into my account?",
      blocks: [
        p(
          "Use Forgot password on the sign-in page with the email address you used before, and set a new password. Your past orders will be there."
        ),
      ],
    },
  ]
  if (f.orderMinimum > 0) {
    ordering.push({
      id: "minimum",
      question: "Is there a minimum order?",
      blocks: [p(`Yes. The minimum order is ${usd(f.orderMinimum)} before shipping. The bag shows how much more you need.`)],
    })
  }
  ordering.push({
    id: "delivery-area",
    question: "Where do you deliver, and when?",
    blocks: [placeholder("Owner: delivery areas, days and hours, and typical delivery times. Do not publish until confirmed.")],
  })

  const paying: FaqItem[] = []
  if (f.payments.length) {
    paying.push({
      id: "payment-methods",
      question: "How can I pay?",
      blocks: [
        p("These payment methods are available at checkout:"),
        list(
          f.payments.map((k) =>
            k === "crypto" && f.cryptoOptions?.length ? `Crypto: ${f.cryptoOptions.join(", ")}, with a quote for an exact amount to send.` : PAYMENT_LINE[k]
          )
        ),
      ],
    })
  } else {
    paying.push({
      id: "payment-methods",
      question: "How can I pay?",
      blocks: [placeholder("Owner: payment methods are not enabled yet. Fill in once at least one is live.")],
    })
  }
  if (f.payments.includes("cashapp")) {
    paying.push({
      id: "cashapp",
      question: "How does paying with Cash App work?",
      blocks: [
        list([
          "Choose Cash App at checkout and place your order.",
          "The next page shows our Cash App name, the exact amount, and a short reference code.",
          "Send exactly that amount and type the reference code in the Cash App note.",
          "Our team matches your payment by hand and marks the order paid. Until then the order shows as awaiting payment.",
          "An order that is not paid in time is cancelled automatically; the deadline is shown with your payment instructions.",
        ]),
      ],
    })
  }
  if (f.payments.includes("crypto")) {
    paying.push({
      id: "crypto",
      question: "How does paying with crypto work?",
      blocks: [
        list([
          f.cryptoOptions?.length ? `Choose crypto at checkout, then pick the network and coin (${f.cryptoOptions.join(", ")}).` : "Choose crypto at checkout, then pick the network and coin.",
          "You get a quote with the exact amount to send to our wallet address. The amount must match exactly.",
          "A quote is valid for a limited time shown on the payment screen.",
          "Your payment counts once the network has confirmed it.",
        ]),
      ],
    })
  }

  const shipping: FaqItem[] = [
    {
      id: "shipping-cost",
      question: "How much does shipping cost?",
      blocks: [
        list([
          `${usd(SHIPPING_TIERS.standardFee)} on orders under ${usd(SHIPPING_TIERS.reducedFrom)}`,
          `${usd(SHIPPING_TIERS.reducedFee)} on orders from ${usd(SHIPPING_TIERS.reducedFrom)}`,
          `Free on orders from ${usd(SHIPPING_TIERS.freeFrom)}`,
        ]),
        p("Every cost is shown before you place your order."),
      ],
    },
    {
      id: "delivery-time",
      question: "How long does delivery take, and can I track my order?",
      blocks: [placeholder("Owner: delivery times and whether tracking is offered.")],
    },
    {
      id: "returns",
      question: "What is your return policy?",
      blocks: [
        placeholder("Owner and counsel: returns, refunds and damaged orders."),
        link("/legal/shipping-returns", "Shipping and returns"),
      ],
    },
  ]

  const extras: FaqItem[] = []
  extras.push({
    id: "reviews",
    question: "Can I write a review?",
    blocks: [
      p(
        "Yes, on the page of a product you bought and paid for. Our team reads every review before it appears. Reviews that make health or effect claims, or share personal details, are not published as written."
      ),
    ],
  })
  if (f.affiliateAccepting) {
    extras.push({
      id: "affiliate",
      question: "Can I earn by referring people?",
      blocks: [p("You can apply to our referral program. Terms apply."), link("/affiliates", "Referral program"), link("/affiliates/terms", "Affiliate terms")],
    })
  }
  if (f.rewards) {
    extras.push({
      id: "rewards",
      question: "How do rewards work?",
      blocks: [placeholder("Owner: confirm the rewards rules before this answer is published (docs/owner-decisions.md, rewards).")],
    })
  }

  const help: FaqItem[] = []
  if (f.contact.channels.length) {
    help.push({
      id: "contact",
      question: "How do I contact you?",
      blocks: [
        list(f.contact.channels.map((c) => `${c.label}: ${c.display}`)),
        ...(f.contact.hours ? [p(`Hours: ${f.contact.hours}`)] : []),
      ],
    })
  }

  return [
    { id: "ordering", heading: "Ordering", items: ordering },
    { id: "paying", heading: "Paying", items: paying },
    { id: "shipping", heading: "Shipping and returns", items: shipping },
    { id: "more", heading: "More", items: extras },
    ...(help.length ? [{ id: "help", heading: "Help", items: help }] : []),
  ].filter((g) => g.items.length)
}

const textOf = (b: Block): string => {
  switch (b.kind) {
    case "p":
      return b.text
    case "list":
      return b.items.join(" ")
    case "link":
      return b.label
    default:
      return ""
  }
}

/** Plain-text answers for FAQPage JSON-LD: only questions with no placeholder in them. */
export function faqEntries(groups: FaqGroup[]): { question: string; answer: string }[] {
  return groups
    .flatMap((g) => g.items)
    .filter((i) => !hasPlaceholder(i.blocks))
    .map((i) => ({
      question: i.question,
      answer: i.blocks
        .map(textOf)
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    }))
    .filter((e) => e.answer)
}

/** True while any answer still needs the owner (a visible placeholder). */
export const faqHasPlaceholder = (groups: FaqGroup[]): boolean => groups.some((g) => g.items.some((i) => hasPlaceholder(i.blocks)))
