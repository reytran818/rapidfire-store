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
  card: "Card",
  crypto: "Crypto: a quote for an exact amount to send.",
  cashapp: "Cash App",
}

export function buildFaq(f: FaqFeatures): FaqGroup[] {
  const ordering: FaqItem[] = [
    {
      id: "age",
      question: "How old do I need to be to order?",
      blocks: [
        p(
          "You must be 21 or older. The site asks for your age when you arrive, and you confirm it again at checkout before an order can be placed."
        ),
      ],
    },
    {
      id: "account",
      question: "Can I check out without an account?",
      blocks: [
        p(
          "Yes. Choose Checkout in your cart. With an account, you can view past orders and choose Add to cart for available items."
        ),
      ],
    },
    {
      id: "guest-order",
      question: "How do I find an order I placed as a guest?",
      blocks: [
        p("Use your order number and the email you used at checkout."),
        link("/order/lookup", "Check order status"),
      ],
    },
    {
      id: "old-account",
      question: "How do I use my account from the old site?",
      blocks: [
        p(
          "Open Account and choose “Forgot password?” On the Reset password screen, enter the email you used on our old site."
        ),
      ],
    },
  ]
  if (f.orderMinimum > 0) {
    ordering.push({
      id: "minimum",
      question: "Is there a minimum order?",
      blocks: [p(`Yes. The minimum order is ${usd(f.orderMinimum)} before shipping. The cart shows how much more you need.`)],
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
      question: "What payment options will I see?",
      blocks: [
        p("See your payment options at checkout."),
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
      question: "How do I pay for my order in Cash App?",
      blocks: [
        list([
          "Choose Cash App at checkout and place your order.",
          "Find the recipient, exact amount and note on your order page.",
          "Send one payment for that exact amount. Include the note shown on your order.",
          "Our team checks payments by hand. Check your order page for confirmation.",
          "Check your order for any payment deadline. Unpaid orders can be canceled.",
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
        p("Check your total at checkout before you order."),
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
