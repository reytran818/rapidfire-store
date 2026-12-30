import {
  BRAND,
  CLAIM_TEMPLATE,
  ORDER_CANCELLED_TEMPLATE,
  ORDER_CONFIRMATION_TEMPLATE,
  ORDER_SHIPPED_TEMPLATE,
  PASSWORD_RESET_TEMPLATE,
  PAYMENT_RECEIVED_TEMPLATE,
  renderTemplate,
  STAFF_ACTION_TEMPLATE,
  STAFF_NEW_ORDER_TEMPLATE,
  type Brand,
  type OrderView,
  type TemplateInput,
} from "../templates"

// All fixtures are invented. No data from the real database is used here.
const brand: Brand = {
  storefrontUrl: "https://shop.example.test",
  complianceFooter: "[21+ COMPLIANCE PLACEHOLDER] Adults 21 and over only.",
  supportEmail: "help@example.test",
}

const RESET_URL = "https://shop.example.test/us/account/reset-password?token=abc.def.ghi&email=buyer%40example.test"

const order: OrderView = {
  id: "order_01TEST",
  displayId: "1042",
  firstName: "Sam",
  placedOn: "Oct 11, 2026, 3:04 AM",
  items: [
    { title: "Blue Dream <b>Pre-roll</b>", variant: "1 g", quantity: 2, unitPrice: "$12.00", total: "$24.00" },
    { title: "Gummies", variant: null, quantity: 1, unitPrice: "$20.00", total: "$20.00" },
  ],
  totals: [
    ["Subtotal", "$44.00"],
    ["Shipping", "$12.99"],
    ["Total", "$56.99"],
  ],
  total: "$56.99",
  shippingMethod: "Standard Shipping",
  address: { name: "Sam Example", lines: ["1 Test Street", "Testville, CA 90000"] },
  payment: { methodLabel: null, paid: false, instructions: null },
  viewUrl: "https://shop.example.test/us/account/orders/details/order_01TEST",
}

const cryptoPending: OrderView = {
  ...order,
  payment: {
    methodLabel: "Crypto",
    paid: false,
    instructions: {
      kind: "crypto",
      paid: false,
      symbol: "USDC",
      network: "Polygon",
      amount: "56.994217",
      address: "0xTESTADDRESS000000000000000000000000dead",
      expiresAt: "Oct 11, 2026, 3:34 AM",
      reference: null,
      notes: ["Send exactly the amount shown, including the last digits."],
    },
  },
}

const cashApp: OrderView = {
  ...order,
  payment: {
    methodLabel: "Cash App",
    paid: false,
    instructions: {
      kind: "cashapp",
      paid: false,
      cashtag: "$RapidFireTest",
      amount: "$56.99",
      reference: "RF-7K2Q",
      payUrl: "https://cash.app/$RapidFireTest/56.99",
      expiresAt: "Oct 11, 2026, 9:04 PM",
      notes: [],
    },
  },
}

const inputs: Array<[string, TemplateInput]> = [
  [CLAIM_TEMPLATE, { template: CLAIM_TEMPLATE, data: { kind: "claim", audience: "customer", firstName: "Sam", resetUrl: RESET_URL, expiresInMinutes: 15 } }],
  [PASSWORD_RESET_TEMPLATE, { template: PASSWORD_RESET_TEMPLATE, data: { kind: "reset", audience: "customer", firstName: null, resetUrl: RESET_URL, expiresInMinutes: 15 } }],
  [ORDER_CONFIRMATION_TEMPLATE, { template: ORDER_CONFIRMATION_TEMPLATE, data: order }],
  [PAYMENT_RECEIVED_TEMPLATE, { template: PAYMENT_RECEIVED_TEMPLATE, data: { order, amount: "$56.99", methodLabel: "Cash App" } }],
  [ORDER_SHIPPED_TEMPLATE, { template: ORDER_SHIPPED_TEMPLATE, data: { order, trackingNumber: "TRACK123", trackingUrl: "https://carrier.example.test/t/TRACK123", carrier: null } }],
  [ORDER_CANCELLED_TEMPLATE, { template: ORDER_CANCELLED_TEMPLATE, data: order }],
  [STAFF_NEW_ORDER_TEMPLATE, { template: STAFF_NEW_ORDER_TEMPLATE, data: { displayId: "1042", total: "$56.99", itemCount: 3, customerName: "Sam Example", customerEmail: "buyer@example.test", shipTo: "Testville, CA", paymentLabel: "Cash App", paid: false, adminUrl: "https://api.example.test/app/orders/order_01TEST" } }],
  [STAFF_ACTION_TEMPLATE, { template: STAFF_ACTION_TEMPLATE, data: { title: "PAID CRYPTO ORDER NEEDS STAFF ACTION", kind: "paid_crypto_needs_action", paymentSessionId: "payses_TEST", cartId: "cart_TEST", orderId: null, reason: "Completing the cart failed 5 times", detectedAt: "2026-10-11T03:00:00.000Z", adminUrl: null } }],
]

describe.each(inputs)("%s", (name, input) => {
  const email = renderTemplate(input, brand)

  it("has a subject, a preheader and both a text and an HTML part", () => {
    expect(email.subject.length).toBeGreaterThan(5)
    expect(email.subject).not.toMatch(/[\r\n]/)
    expect(email.preheader.length).toBeGreaterThan(5)
    expect(email.text.length).toBeGreaterThan(50)
    expect(email.html.startsWith("<!doctype html>")).toBe(true)
  })

  it("is mobile friendly and uses the brand colours", () => {
    expect(email.html).toContain('name="viewport" content="width=device-width, initial-scale=1"')
    expect(email.html).toContain("max-width:600px")
    expect(email.html).toContain(BRAND.magenta)
    expect(email.html).toContain(BRAND.black)
  })

  it("carries the 21+ compliance footer in both parts", () => {
    expect(email.html).toContain("[21+ COMPLIANCE PLACEHOLDER]")
    expect(email.text).toContain("[21+ COMPLIANCE PLACEHOLDER]")
  })

  it("has no tracking pixel, only fixed storefront art and no script", () => {
    for (const [tag] of email.html.matchAll(/<img\b[^>]*>/gi)) {
      expect(tag).toMatch(/^<img src="https:\/\/shop\.example\.test\/brand\/email\/(rf|lock|parcel|receipt)\.png" width="(36|96)" height="\2" alt="" /)
    }
    expect(email.html).not.toMatch(/<script/i)
    expect(email.html).not.toMatch(/url\(\s*['"]?https?:/i)
    expect(email.html).not.toMatch(/utm_|\/track\/|\/open\?|pixel/i)
  })

  it(`keeps the plain-text part free of HTML (${name})`, () => {
    expect(email.text).not.toMatch(/<\/?(p|td|tr|table|div|span|a)\b/i)
  })
})

describe("claim and password reset emails", () => {
  it("claim: says 15 minutes and single use, and links the storefront reset page in both parts", () => {
    const e = renderTemplate(inputs[0][1], brand)
    expect(e.subject).toBe("Claim your Rapid Fire account")
    for (const part of [e.html, e.text]) {
      expect(part).toMatch(/15 minutes/)
      expect(part).toMatch(/once/)
    }
    expect(e.text).toContain(RESET_URL)
    expect(e.html).toContain(RESET_URL.replace(/&/g, "&amp;"))
    expect(e.text).toContain("Hi Sam,")
  })

  it("reset: plain wording without a name", () => {
    const e = renderTemplate(inputs[1][1], brand)
    expect(e.subject).toBe("Reset your Rapid Fire password")
    expect(e.text).toMatch(/^Hi,/m)
    expect(e.text).toMatch(/15 minutes/)
  })

  it("staff reset points at the admin wording", () => {
    const e = renderTemplate(
      { template: PASSWORD_RESET_TEMPLATE, data: { kind: "reset", audience: "staff", firstName: null, resetUrl: "https://api.example.test/app/reset-password?token=t&email=s%40x.test", expiresInMinutes: 15 } },
      brand
    )
    expect(e.subject).toBe("Reset your Rapid Fire admin password")
    expect(e.text).toContain("admin sign-in page")
  })
})

describe("order emails", () => {
  it("escapes customer-controlled text", () => {
    const e = renderTemplate({ template: ORDER_CONFIRMATION_TEMPLATE, data: order }, brand)
    expect(e.html).not.toContain("<b>Pre-roll</b>")
    expect(e.html).toContain("&lt;b&gt;Pre-roll&lt;/b&gt;")
  })

  it("never links a non-http URL (tracking link from staff input)", () => {
    const e = renderTemplate(
      { template: ORDER_SHIPPED_TEMPLATE, data: { order, trackingNumber: "T1", trackingUrl: "javascript:alert(1)", carrier: null } },
      brand
    )
    expect(e.html).not.toContain("javascript:")
    expect(e.text).not.toContain("javascript:")
  })

  it("crypto: shows the exact amount, network and address while payment is due", () => {
    const e = renderTemplate({ template: ORDER_CONFIRMATION_TEMPLATE, data: cryptoPending }, brand)
    for (const part of [e.html, e.text]) {
      expect(part).toContain("56.994217")
      expect(part).toContain("USDC")
      expect(part).toContain("Polygon")
      expect(part).toContain("0xTESTADDRESS000000000000000000000000dead")
    }
    expect(e.subject).toBe("Order #1042 confirmed")
  })

  it("crypto: reads as a receipt once verified", () => {
    const paid: OrderView = {
      ...cryptoPending,
      payment: { ...cryptoPending.payment, paid: true, instructions: { ...(cryptoPending.payment.instructions as never as object), paid: true } as never },
    }
    const e = renderTemplate({ template: ORDER_CONFIRMATION_TEMPLATE, data: paid }, brand)
    expect(e.text).toMatch(/payment received \(crypto\)/i)
    expect(e.text).not.toMatch(/how to pay with crypto/i)
  })

  it("Cash App: shows amount, cashtag and reference", () => {
    const e = renderTemplate({ template: ORDER_CONFIRMATION_TEMPLATE, data: cashApp }, brand)
    for (const part of [e.html, e.text]) {
      expect(part).toContain("$56.99")
      expect(part).toContain("$RapidFireTest")
      expect(part).toContain("RF-7K2Q")
    }
    expect(e.text).toContain("How to pay with Cash App")
    expect(e.html).toContain("https://cash.app/$RapidFireTest/56.99")
  })

  it("cancelled and shipped carry the order number and a support route", () => {
    const cancelled = renderTemplate({ template: ORDER_CANCELLED_TEMPLATE, data: order }, brand)
    expect(cancelled.subject).toBe("Order #1042 was cancelled")
    expect(cancelled.text).toContain("help@example.test")
    const shipped = renderTemplate(inputs[4][1], brand)
    expect(shipped.text).toContain("TRACK123")
    expect(shipped.text).toContain("https://carrier.example.test/t/TRACK123")
  })

  it("staff alert for stuck crypto orders names the condition ops greps for", () => {
    const e = renderTemplate(inputs[7][1], brand)
    expect(e.subject).toBe("ACTION NEEDED: PAID CRYPTO ORDER NEEDS STAFF ACTION")
    expect(e.text).toContain("payses_TEST")
  })
})

describe("staff-action-required for shared-pool stock", () => {
  const render = (kind: "order_pool_oversold" | "paid_cart_stock_not_placed", extra: Record<string, unknown> = {}) =>
    renderTemplate(
      {
        template: STAFF_ACTION_TEMPLATE,
        data: {
          title: kind === "order_pool_oversold" ? "A STOCK POOL THIS ORDER DRAWS ON IS BELOW ZERO" : "PAID CART NOT PLACED: A LINE IS OVER STOCK",
          kind,
          paymentSessionId: null,
          cartId: "cart_TEST",
          orderId: kind === "order_pool_oversold" ? "order_01TEST" : null,
          reason: "Example Flower (inventory item iitem_TEST): needs 49, -1 available.",
          detectedAt: "2026-11-03T03:00:00.000Z",
          adminUrl: kind === "order_pool_oversold" ? "https://api.example.test/app/orders/order_01TEST" : null,
          ...extra,
        },
      } as TemplateInput,
      brand
    )

  it("the placed-order kind carries the order id and the admin button, and does not send staff to a block explorer or claim the order is paid", () => {
    const e = render("order_pool_oversold")
    expect(e.subject).toBe("ACTION NEEDED: A STOCK POOL THIS ORDER DRAWS ON IS BELOW ZERO")
    expect(e.text).toContain("order_01TEST")
    expect(e.text).toContain("https://api.example.test/app/orders/order_01TEST")
    expect(e.text).toContain("Staff notes")
    expect(e.text).not.toMatch(/block explorer|crypto payment was verified|customer has paid/i)
  })

  it("the not-placed kind says the order was most likely not placed, names the cart and has no block-explorer instruction", () => {
    const e = render("paid_cart_stock_not_placed")
    expect(e.text).toContain("most likely NOT placed")
    expect(e.text).toContain("cart_TEST")
    expect(e.text).toContain("refund by hand")
    expect(e.text).not.toMatch(/block explorer/i)
  })

  it("the crypto kinds keep their block-explorer closing", () => {
    expect(render("order_pool_oversold").text).not.toContain("block explorer")
    const crypto = renderTemplate(inputsFor("paid_crypto_needs_action"), brand)
    expect(crypto.text).toContain("block explorer")
  })
})

function inputsFor(kind: string): TemplateInput {
  return {
    template: STAFF_ACTION_TEMPLATE,
    data: { title: "PAID CRYPTO ORDER NEEDS STAFF ACTION", kind, paymentSessionId: "payses_TEST", cartId: "cart_TEST", orderId: null, reason: "x", detectedAt: "2026-10-11T03:00:00.000Z", adminUrl: null },
  } as TemplateInput
}
