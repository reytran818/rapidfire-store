import fs from "node:fs"
import path from "node:path"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { HttpTypes } from "@medusajs/types"

import OrderConfirmedError from "../../../app/[countryCode]/(main)/order/[id]/confirmed/error"
import OrderCard from "@modules/account/components/order-card"
import { hasCashAppPayment } from "@modules/checkout/components/cashapp-payment/utils"
import Help from "@modules/order/components/help"
import OrderDetails from "@modules/order/components/order-details"
import OrderSummary from "@modules/order/components/order-summary"
import PaymentDetails from "@modules/order/components/payment-details"
import ReviewsSection from "@modules/reviews/reviews-section"

jest.mock("@octopay/medusa-storefront", () => ({ isOctoPayProvider: (id?: string | null) => !!id?.startsWith("pp_octopay") }))
jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
jest.mock("next/image", () => function Image({ alt, sizes }: { alt: string; sizes?: string }) { return <img alt={alt} sizes={sizes} /> })
jest.mock("@modules/reviews/deferred-report-button", () => () => null)
jest.mock("@modules/reviews/deferred-review-form", () => () => null)
jest.mock("@lib/hooks/use-reorder", () => ({ useReorder: () => ({ reorder: jest.fn(), pendingId: null }) }))
jest.mock("@modules/common/components/localized-client-link", () =>
  function Link({ href, children }: { href: string; children: React.ReactNode }) {
    return <a href={href}>{children}</a>
  },
)

const order = (provider: string, status: string, captured: string | null = null) =>
  ({
    id: "order_1",
    display_id: 7,
    email: "customer@example.com",
    created_at: "2026-12-25T04:00:00.000Z",
    currency_code: "usd",
    total: 35,
    fulfillment_status: "not_fulfilled",
    payment_status: status,
    items: [{ id: "line_1", title: "High Crawler", quantity: 1, thumbnail: "http://localhost:9100/static/a.webp" }],
    payment_collections: [{ status, payments: [{ provider_id: provider, amount: 35, captured_at: captured, data: {} }] }],
  }) as unknown as HttpTypes.StoreOrder

const words = (element: React.ReactElement) => renderToStaticMarkup(element).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
const both = (o: HttpTypes.StoreOrder) => [words(<PaymentDetails order={o} />), words(<OrderDetails order={o} showStatus />)]

it("warns against ordering twice when confirmation details fail to load", () => {
  const text = words(<OrderConfirmedError error={new Error("read failed")} />)
  expect(text).toContain("Your order may already be placed. Don’t order again. Try again to view your details.")
  expect(text).not.toContain("Your order was placed")
})

it("leaves Cash App status to the live view while the original order shows authorization", () => {
  for (const text of both(order("pp_cashapp_default", "authorized"))) {
    expect(text).toContain("Check the Cash App status above")
    expect(text).not.toMatch(/authorized|captured|waiting for payment|payment confirmed/i)
  }
})

it("keeps the recorded state of a paid Cash App order and of every other method", () => {
  const [details, status] = both(order("pp_cashapp_default", "captured", "2026-12-25T05:00:00.000Z"))
  expect(details).toContain("Paid Dec 2")
  expect(status).toContain("Payment status: Captured")
  for (const text of both(order("pp_octopay_native", "authorized"))) expect(text).toContain("Authorized")
})

it("does not ask for Cash App money after that try was cancelled and another method was used", () => {
  const paid = order("pp_octopay_native", "authorized")
  const payments = paid.payment_collections![0].payments!
  payments.unshift({ ...payments[0], provider_id: "pp_cashapp_default", canceled_at: "2026-12-25T04:01:00.000Z" } as never)
  for (const text of both(paid)) expect(text).not.toContain("Waiting for payment")
  expect(hasCashAppPayment(paid)).toBe(false) // no Cash App instructions either
  expect(hasCashAppPayment(order("pp_cashapp_default", "authorized"))).toBe(true)
})

it("writes $0.00 for free shipping and for an order paid with store credit", () => {
  const paid = { ...order("pp_cashapp_default", "captured"), item_total: 149, shipping_total: 0, total: 0 } as HttpTypes.StoreOrder
  const text = words(<OrderSummary order={paid} />)
  expect(text).toContain("Subtotal $149.00")
  expect(text).toContain("Shipping $0.00")
  expect(text).toContain("Total $0.00")
})

it("writes the day of a review on the store's clock", () => {
  const review = { id: "r1", rating: 5, body: "Good", display_name: "A. B.", created_at: "2026-12-26T04:30:00.000Z" }
  const data = { summary: { count: 1, average: 5 }, reviews: [review] } as never
  expect(renderToStaticMarkup(<ReviewsSection productId="p1" productName="Gummy" data={data} />)).toContain(">Dec 25, 2026</time>")
})

it("links the help below an order only to pages that exist", () => {
  const links = Array.from(renderToStaticMarkup(<Help />).matchAll(/href="([^"#]+)/g), (m) => m[1])
  expect(links).toEqual(["/help", "/legal/shipping-returns"])
  const app = path.join(__dirname, "../../../app/[countryCode]/(main)")
  expect(fs.existsSync(path.join(app, "help/page.tsx"))).toBe(true)
  expect(fs.readFileSync(path.join(__dirname, "../../../lib/content/legal-slugs.ts"), "utf8")).toContain('"shipping-returns"')
})

it("names the source order on Add to cart without using the internal id", () => {
  const html = renderToStaticMarkup(<OrderCard order={order("pp_cashapp_default", "authorized")} primary />)
  expect(html).toContain('aria-label="Add to cart from order #7"')
  expect(html).toContain(">Add to cart</button>")
  const unnumbered = { ...order("pp_cashapp_default", "authorized"), display_id: undefined }
  const fallback = renderToStaticMarkup(<OrderCard order={unnumbered} primary />)
  expect(fallback).toContain('aria-label="Add to cart from your Dec 24, 2026 order"')
})

it("shows the photos of an order in square frames, asked for at the size they are shown", () => {
  const html = renderToStaticMarkup(<OrderCard order={order("pp_cashapp_default", "authorized")} primary />)
  expect(html).toContain("aspect-[1/1]")
  expect(html).not.toContain("aspect-[9/16]")
  expect(html).toContain('sizes="64px"')
})

// After an order Next puts the focus on the first element of the shop's layout. Only the keyboard may make it visible.
it("does not lay the skip link over the logo when a shopper comes from checkout", () => {
  const layout = fs.readFileSync(path.join(__dirname, "../../../app/[countryCode]/(main)/layout.tsx"), "utf8")
  const link = layout.slice(layout.indexOf('href="#main-content"'), layout.indexOf("Skip to content"))
  expect(link).toContain("focus-visible:not-sr-only")
  expect(link).not.toMatch(/\bfocus:/)
})

describe("a cancelled order reads the same everywhere", () => {
  const cancelled = (status: string, captured: string | null = null) =>
    ({ ...order("pp_cashapp_default", status, captured), status: "canceled" }) as HttpTypes.StoreOrder

  it("does not say Paid or Captured on the details page for a cancelled paid order", () => {
    const o = cancelled("captured", "2026-12-25T05:00:00.000Z")
    const [details, status] = both(o)
    expect(status).toContain("Order status: Cancelled")
    expect(status).toContain("Payment status: Payment received. No refund is recorded yet")
    expect(status).not.toMatch(/Captured|Paid/)
    expect(details).not.toMatch(/Paid /)
    expect(details).toContain("Payment received. No refund is recorded yet")
    expect(words(<OrderCard order={o} primary={false} />)).toContain("Payment received. No refund is recorded yet")
  })

  it("says the customer was not charged when a cancelled order never took money", () => {
    for (const text of both(cancelled("authorized"))) expect(text).toContain("Cancelled, you were not charged")
  })
})
