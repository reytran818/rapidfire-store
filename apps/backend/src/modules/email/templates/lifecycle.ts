import { type Block, type Brand, type RenderedEmail, renderDocument } from "./layout"
import type { AbandonedCartData, MarketingConfirmData, StoreNewsData, VerifyEmailData, WelcomeData } from "./types"

// Lifecycle email. Copy rules (docs/product-marketing-context.md, california-cannabis-copy): facts only,
// no effect, potency or health words, no price-deal or urgency language, no "free", no discounts claimed
// beyond the code staff entered. Reminders carry an unsubscribe link and the postal address.

export const MARKETING_CONFIRM_TEMPLATE = "marketing-confirm"
export const ABANDONED_CART_1_TEMPLATE = "abandoned-cart-1"
export const ABANDONED_CART_2_TEMPLATE = "abandoned-cart-2"
export const WELCOME_TEMPLATE = "welcome"
export const VERIFY_EMAIL_TEMPLATE = "verify-email"
export const STORE_NEWS_TEMPLATE = "store-news"

const hi = (firstName: string | null) => (firstName ? `Hi ${firstName},` : "Hi,")

/** Double opt-in: sent to the address that asked for marketing email. Nothing changes until it is clicked. */
export function renderMarketingConfirm(data: MarketingConfirmData, brand: Brand): RenderedEmail {
  const blocks: Block[] = [
    {
      type: "p",
      text:
        `${hi(data.firstName)}\nWe received a request to send Rapid Fire news and offers to this email address. ` +
        "Confirm to start receiving them.",
    },
    { type: "button", label: "Confirm email preferences", url: data.confirmUrl },
    {
      type: "notice",
      title: "Not you?",
      lines: [
        "Ignore this email and nothing changes. You will not get marketing email unless you confirm.",
        `The link works for ${data.expiresInDays} days.`,
        "Order and account emails are separate and keep coming either way.",
      ],
    },
    { type: "link", label: "If the button does not work, copy this link into your browser:", url: data.confirmUrl },
  ]
  return renderDocument(
    {
      subject: "Confirm your Rapid Fire email preferences",
      preheader: "Confirm to start receiving Rapid Fire news and offers.",
      heading: "Confirm your email preferences",
      hero: { section: "Email", art: "letter", lines: ["Confirm your", "preferences."] },
      blocks,
    },
    brand
  )
}

/** Abandoned-checkout reminder. Step 2 is the last one and says so. */
export function renderAbandonedCart(data: AbandonedCartData, brand: Brand): RenderedEmail {
  const last = data.step === 2
  const blocks: Block[] = [
    {
      type: "p",
      text: last
        ? `${hi(data.firstName)}\nYour cart is still saved. This is the last reminder we will send about it.`
        : `${hi(data.firstName)}\nYour cart is saved. You can pick up where you left off.`,
    },
    { type: "items", items: data.items, totals: [["Subtotal", data.subtotal]] },
    { type: "button", label: "Return to your cart", url: data.restoreUrl },
    {
      type: "p",
      muted: true,
      text: "Prices, availability, shipping and any applicable taxes are confirmed at checkout.",
    },
    { type: "link", label: "If the button does not work, copy this link into your browser:", url: data.restoreUrl },
  ]
  return renderDocument(
    {
      subject: last ? "Your Rapid Fire cart is still saved" : "You left items in your Rapid Fire cart",
      preheader: last ? "This is the last reminder about your cart." : "Your cart is saved if you want to finish your order.",
      hero: { section: "Your cart", art: "cart", lines: ["Your cart is", last ? "still saved." : "saved."] },
      heading: last ? "Your cart is still saved" : "Your cart is saved",
      blocks,
      marketing: data.marketing,
    },
    brand
  )
}

/**
 * The one generic promotional campaign ("store news"). Staff write a subject, a headline and a few plain paragraphs; the
 * words are screened with the advertising rules before they can be sent (lib/campaigns/campaign.ts (screenCampaign)). No campaign images, no
 * tracked links: the only link is the store's own shop page. Promotional, so it always carries the unsubscribe footer.
 */
export function renderStoreNews(data: StoreNewsData, brand: Brand): RenderedEmail {
  const blocks: Block[] = []
  if (data.testNote) {
    blocks.push({ type: "notice", title: "Test copy", lines: [data.testNote] })
  }
  for (const text of data.paragraphs) {
    blocks.push({ type: "p", text })
  }
  if (data.shopUrl) {
    blocks.push({ type: "button", label: "Visit the shop", url: data.shopUrl })
  }
  const first = data.paragraphs[0] ?? data.headline
  return renderDocument(
    {
      subject: data.testNote ? `[Test] ${data.subject}` : data.subject,
      preheader: first.length > 110 ? `${first.slice(0, 107)}...` : first,
      heading: data.headline,
      hero: { section: "Store news", art: "letter" },
      blocks,
      marketing: data.marketing,
    },
    brand
  )
}

/**
 * Welcome for a new storefront registration. Plain "your account is ready" mail when there is no code;
 * with a code from settings it is promotional and carries the unsubscribe footer.
 */
export function renderWelcome(data: WelcomeData, brand: Brand): RenderedEmail {
  const blocks: Block[] = [
    {
      type: "p",
      text:
        `${hi(data.firstName)}\nYour Rapid Fire account is ready. Sign in to see your orders and keep your ` +
        "addresses saved.",
    },
  ]
  if (data.couponCode) {
    blocks.push({
      type: "notice",
      title: "Your welcome code",
      lines: [data.couponCode, "Enter it at checkout. Eligibility and any terms are confirmed there."],
    })
  }
  blocks.push(
    { type: "button", label: "Start shopping", url: data.shopUrl },
    { type: "link", label: "Your account:", url: data.accountUrl },
    {
      type: "p",
      muted: true,
      text:
        "You are receiving this one message because you created an account. Marketing email is off unless you " +
        `turn it on and confirm it. You can choose what you get here: ${data.preferencesUrl}`,
    }
  )
  return renderDocument(
    {
      subject: "Welcome to Rapid Fire",
      preheader: "Your account is ready.",
      heading: "Your account is ready",
      hero: { section: "Account", art: "letter", lines: ["Welcome to", "Rapid Fire."] },
      blocks,
      ...(data.marketing ? { marketing: data.marketing } : {}),
    },
    brand
  )
}

/**
 * Account email verification (Medusa's optional auth verification, off until the owner enables it). Transactional:
 * it proves the address belongs to the person signing up.
 */
export function renderVerifyEmail(data: VerifyEmailData, brand: Brand): RenderedEmail {
  const blocks: Block[] = [
    { type: "p", text: "Confirm this email address to finish creating your Rapid Fire account." },
    { type: "button", label: "Verify your email", url: data.verifyUrl },
    {
      type: "notice",
      title: `Link expires in ${data.expiresInMinutes} minutes`,
      lines: ["If it has expired, sign in to get a new one."],
    },
    { type: "link", label: "If the button does not work, copy this link into your browser:", url: data.verifyUrl },
    { type: "p", muted: true, text: "Did not create an account? You can ignore this email." },
  ]
  return renderDocument(
    {
      subject: "Verify your Rapid Fire email",
      preheader: "Confirm your email address to finish creating your account.",
      heading: "Verify your email",
      hero: { section: "Account", art: "letter", lines: ["Verify your", "email."] },
      blocks,
    },
    brand
  )
}
