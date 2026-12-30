import {
  ABANDONED_CART_1_TEMPLATE,
  ABANDONED_CART_2_TEMPLATE,
  CASHAPP_REMINDER_TEMPLATE,
  MARKETING_CONFIRM_TEMPLATE,
  ORDER_DELIVERED_TEMPLATE,
  ORDER_REFUNDED_TEMPLATE,
  renderTemplate,
  STORE_NEWS_TEMPLATE,
  VERIFY_EMAIL_TEMPLATE,
  WELCOME_TEMPLATE,
  type Brand,
  type MarketingFooter,
  type OrderView,
  type TemplateInput,
} from "../templates"

// All fixtures are invented.
const brand: Brand = {
  storefrontUrl: "https://shop.example.test",
  complianceFooter: "[21+ COMPLIANCE PLACEHOLDER] Adults 21 and over only.",
  supportEmail: "help@example.test",
}

const footer: MarketingFooter = {
  reason: "You are receiving this because you started a checkout on Rapid Fire with this email address.",
  unsubscribeUrl: "https://shop.example.test/us/unsubscribe?t=TOKEN",
  oneClickUrl: "https://shop.example.test/api/email/unsubscribe?t=TOKEN",
  preferencesUrl: null,
  postalAddress: "1 Example Street, Example City, CA 90000",
}

const order: OrderView = {
  id: "order_01TEST",
  displayId: "1042",
  firstName: "Sam",
  placedOn: "Oct 11, 2026, 3:04 AM",
  items: [{ title: "Example Pre-roll", variant: "1 g", quantity: 2, unitPrice: "$12.00", total: "$24.00" }],
  totals: [["Total", "$24.00"]],
  total: "$24.00",
  shippingMethod: null,
  address: null,
  payment: {
    methodLabel: "Cash App",
    paid: false,
    instructions: {
      kind: "cashapp",
      paid: false,
      cashtag: "$ExampleShop",
      amount: "$24.00",
      reference: "RF-7K2Q",
      payUrl: "https://cash.app/$ExampleShop/24.00",
      expiresAt: null,
      notes: [],
    },
  },
  viewUrl: "https://shop.example.test/us/account/orders/details/order_01TEST",
}

const reminderItems = [{ title: "Example Pre-roll", variant: "1 g", quantity: 2, unitPrice: "$12.00", total: "$24.00" }]

const inputs: Array<[string, TemplateInput]> = [
  [MARKETING_CONFIRM_TEMPLATE, { template: MARKETING_CONFIRM_TEMPLATE, data: { firstName: "Sam", confirmUrl: "https://shop.example.test/us/email/confirm?t=ABC", expiresInDays: 7 } }],
  [
    ABANDONED_CART_1_TEMPLATE,
    { template: ABANDONED_CART_1_TEMPLATE, data: { step: 1, firstName: "Sam", items: reminderItems, subtotal: "$24.00", restoreUrl: "https://shop.example.test/us/cart/recover?t=ABC", marketing: footer } },
  ],
  [
    ABANDONED_CART_2_TEMPLATE,
    { template: ABANDONED_CART_2_TEMPLATE, data: { step: 2, firstName: null, items: reminderItems, subtotal: "$24.00", restoreUrl: "https://shop.example.test/us/cart/recover?t=ABC", marketing: footer } },
  ],
  [
    WELCOME_TEMPLATE,
    { template: WELCOME_TEMPLATE, data: { firstName: "Sam", shopUrl: "https://shop.example.test/us", accountUrl: "https://shop.example.test/us/account", preferencesUrl: "https://shop.example.test/us/account/email-preferences", couponCode: null, marketing: null } },
  ],
  [
    `${WELCOME_TEMPLATE}+code`,
    { template: WELCOME_TEMPLATE, data: { firstName: "Sam", shopUrl: "https://shop.example.test/us", accountUrl: "https://shop.example.test/us/account", preferencesUrl: "https://shop.example.test/us/account/email-preferences", couponCode: "WELCOME10", marketing: { ...footer, preferencesUrl: "https://shop.example.test/us/account/email-preferences", reason: "You are receiving this because you created a Rapid Fire account." } } },
  ],
  [VERIFY_EMAIL_TEMPLATE, { template: VERIFY_EMAIL_TEMPLATE, data: { verifyUrl: "https://shop.example.test/us/verify-account?token=ABC", expiresInMinutes: 60 } }],
  [ORDER_DELIVERED_TEMPLATE, { template: ORDER_DELIVERED_TEMPLATE, data: { order, deliveredOn: "Oct 12, 2026" } }],
  [ORDER_REFUNDED_TEMPLATE, { template: ORDER_REFUNDED_TEMPLATE, data: { order, amount: "$24.00", methodLabel: "Cash App", manualPayout: true, full: true } }],
  [CASHAPP_REMINDER_TEMPLATE, { template: CASHAPP_REMINDER_TEMPLATE, data: { order, cancelsAt: "Oct 12, 2026, 3:04 AM" } }],
]

// California cannabis copy rules (docs/product-marketing-context.md): none of these may appear in a message.
const FORBIDDEN =
  /\b(free|sale|discount|deal|limited|hurry|last chance|don't miss|act now|best|premium|potent|relax\w*|sleep|pain|anxiety|wellness|medicin\w*|therapeutic|candy|treat|giveaway|bundle|save|% off)\b/i

describe.each(inputs)("%s", (_name, input) => {
  const rendered = renderTemplate(input, brand)

  it("renders HTML and plain text with a subject, one primary action and no tracking", () => {
    expect(rendered.subject.length).toBeGreaterThan(5)
    expect(rendered.subject).not.toMatch(/[\r\n]/)
    expect(rendered.html).toContain("<!doctype html>")
    expect(rendered.text.length).toBeGreaterThan(50)
    expect(rendered.html).not.toMatch(/<img(?! src="https:\/\/shop\.example\.test\/brand\/email\/(rf|letter|cart|door|receipt)\.png")|<script\b|pixel|track\.|utm_/i)
    expect(rendered.text).not.toMatch(/<[a-z]+[^>]*>/i)
  })

  it("keeps the compliance wording rules: no deal, urgency, effect or health words, no exclamation marks or emoji", () => {
    // The wording a person reads. The code in WELCOME is the owner's string and is excluded by shape.
    const words = rendered.text.replace(/WELCOME10/g, "")
    expect(words).not.toMatch(FORBIDDEN)
    expect(words).not.toContain("!")
    expect(words).not.toMatch(/\p{Extended_Pictographic}/u)
    expect(words).not.toContain("—")
  })
})

describe("abandoned-cart wording", () => {
  it.each([ABANDONED_CART_1_TEMPLATE, ABANDONED_CART_2_TEMPLATE])("%s says cart in the subject, HTML and plain text", (template) => {
    const input = inputs.find(([name]) => name === template)![1]
    const out = renderTemplate(input, brand)
    expect(out.subject).toBe(template === ABANDONED_CART_1_TEMPLATE
      ? "You left items in your Rapid Fire cart"
      : "Your Rapid Fire cart is still saved")
    for (const body of [out.html, out.text]) {
      expect(body).toContain("Return to your cart")
      expect(body).toContain(template === ABANDONED_CART_1_TEMPLATE ? "Your cart is saved" : "Your cart is still saved")
      expect(body).not.toMatch(/\bbag\b/i)
      expect(body).toContain("https://shop.example.test/us/cart/recover?t=ABC")
    }
  })
})

describe("marketing footer and headers", () => {
  const marketingTemplates = inputs.filter(([name]) => name.startsWith("abandoned-cart") || name.endsWith("+code"))
  it.each(marketingTemplates)("%s carries an unsubscribe link, the postal address and RFC 8058 headers", (_n, input) => {
    const out = renderTemplate(input, brand)
    expect(out.text).toContain("Unsubscribe: https://shop.example.test/us/unsubscribe?t=TOKEN")
    expect(out.html).toContain('href="https://shop.example.test/us/unsubscribe?t=TOKEN"')
    expect(out.text).toContain("1 Example Street, Example City, CA 90000")
    expect(out.text).toContain("You are receiving this because")
    expect(out.text).toContain("This is an advertisement from Rapid Fire.")
    expect(out.text).toContain("Rapid Fire, 1 Example Street, Example City, CA 90000")
    expect(out.headers).toEqual({
      "List-Unsubscribe": "<https://shop.example.test/api/email/unsubscribe?t=TOKEN>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    })
  })

  it("transactional templates have no unsubscribe footer and no extra headers", () => {
    for (const [name, input] of inputs) {
      if (marketingTemplates.some(([n]) => n === name)) continue
      const out = renderTemplate(input, brand)
      expect(out.headers).toBeUndefined()
      expect(out.text).not.toMatch(/Unsubscribe:/)
    }
  })

  it("the welcome email without a code is not promotional", () => {
    const out = renderTemplate(inputs.find(([n]) => n === WELCOME_TEMPLATE)![1], brand)
    expect(out.text).not.toContain("welcome code")
    expect(out.text).toContain("Marketing email is off unless you turn it on and confirm it")
  })

  it("the second reminder says it is the last", () => {
    const out = renderTemplate(inputs.find(([n]) => n === ABANDONED_CART_2_TEMPLATE)![1], brand)
    expect(out.text).toContain("last reminder")
  })

  it("an HTML-looking item title is escaped", () => {
    const out = renderTemplate(
      { template: ABANDONED_CART_1_TEMPLATE, data: { step: 1, firstName: null, items: [{ title: "<b>x</b>", variant: null, quantity: 1, unitPrice: "$1.00", total: "$1.00" }], subtotal: "$1.00", restoreUrl: "https://shop.example.test/us/cart/recover?t=A", marketing: footer } },
      brand
    )
    expect(out.html).not.toContain("<b>x</b>")
    expect(out.html).toContain("&lt;b&gt;x&lt;/b&gt;")
  })
})

describe("order status emails", () => {
  it("refund wording is honest about manual payouts and about card refunds", () => {
    const manual = renderTemplate({ template: ORDER_REFUNDED_TEMPLATE, data: { order, amount: "$24.00", methodLabel: "Cash App", manualPayout: true, full: true } }, brand)
    expect(manual.text).toContain("sent by our team by hand")
    const card = renderTemplate({ template: ORDER_REFUNDED_TEMPLATE, data: { order, amount: "$10.00", methodLabel: "Card", manualPayout: false, full: false } }, brand)
    expect(card.text).toContain("a partial refund of $10.00")
    expect(card.text).toContain("depends on your bank or card issuer")
    expect(card.text).not.toMatch(/within \d+|business days|instantly/i)
  })

  it("the Cash App reminder repeats the payment instructions and the cancel time, and promises no delivery time", () => {
    const out = renderTemplate({ template: CASHAPP_REMINDER_TEMPLATE, data: { order, cancelsAt: "Oct 12, 2026, 3:04 AM" } }, brand)
    expect(out.subject).toBe("Reminder: payment for order #1042")
    expect(out.text).toContain("cancelled on Oct 12, 2026, 3:04 AM")
    expect(out.text).toContain("$ExampleShop")
    expect(out.text).toContain("RF-7K2Q")
    expect(out.text).toContain("Already paid?")
  })

  it("the delivered email states only that staff marked the order delivered", () => {
    const out = renderTemplate({ template: ORDER_DELIVERED_TEMPLATE, data: { order, deliveredOn: null } }, brand)
    expect(out.text).toContain("was marked delivered.")
    expect(out.text).not.toMatch(/arriv|on time|fast/i)
  })
})


describe("store-news (the one generic campaign template)", () => {
  const data = {
    subject: "New this week at Rapid Fire",
    headline: "What is new",
    paragraphs: ["First paragraph with <b>tags</b> & an ampersand.", "Second paragraph."],
    shopUrl: "https://shop.example.test/us/store",
    marketing: footer,
    testNote: null,
  }
  const out = renderTemplate({ template: STORE_NEWS_TEMPLATE, data }, brand)

  it("is promotional: advertisement line, unsubscribe link, postal address and one-click headers", () => {
    expect(out.subject).toBe("New this week at Rapid Fire")
    expect(out.text).toContain("This is an advertisement from Rapid Fire.")
    expect(out.text).toContain(footer.postalAddress)
    expect(out.html).toContain("https://shop.example.test/us/unsubscribe?t=TOKEN")
    expect(out.headers?.["List-Unsubscribe"]).toBe("<https://shop.example.test/api/email/unsubscribe?t=TOKEN>")
    expect(out.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click")
  })
  it("has a plain-text part, escapes the copy and carries only fixed storefront art", () => {
    expect(out.text).toContain("First paragraph with <b>tags</b> & an ampersand.")
    expect(out.html).toContain("&lt;b&gt;tags&lt;/b&gt; &amp; an ampersand.")
    expect(out.html).not.toMatch(/<img(?! src="https:\/\/shop\.example\.test\/brand\/email\/(rf|letter)\.png")/i)
    expect(out.text).toContain("Second paragraph.")
  })
  it("links only to the shop when asked, and not at all otherwise", () => {
    expect(out.html).toContain("https://shop.example.test/us/store")
    const without = renderTemplate({ template: STORE_NEWS_TEMPLATE, data: { ...data, shopUrl: null } }, brand)
    expect(without.html).not.toContain("/us/store")
    expect(without.text).not.toContain("/us/store")
  })
  it("a test copy says so, in the subject and the body", () => {
    const test = renderTemplate({ template: STORE_NEWS_TEMPLATE, data: { ...data, testNote: "Test copy for staff." } }, brand)
    expect(test.subject).toBe("[Test] New this week at Rapid Fire")
    expect(test.text).toContain("Test copy for staff.")
  })
})
