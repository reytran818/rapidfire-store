import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { HttpTypes } from "@medusajs/types"

import Overview from "../index"
import OrderCard from "../../order-card"

jest.mock("@modules/account/components/rewards-panel", () => () => null)
jest.mock("@modules/products/components/thumbnail", () => () => null)
jest.mock("@lib/hooks/use-reorder", () => ({ useReorder: () => ({ reorder: jest.fn(), pendingId: null }) }))
jest.mock("@modules/common/components/localized-client-link", () =>
  function MockLocalizedLink({ href, children }: { href: string; children: React.ReactNode }) {
    return <a href={href}>{children}</a>
  },
)

const render = (orders: HttpTypes.StoreOrder[] | null, navigation?: React.ReactNode) =>
  renderToStaticMarkup(<Overview customer={null} orders={orders} navigation={navigation} />)

it("shows a browse action for an empty order history", () => {
  const html = render([])
  expect(html).toContain("No recent orders")
  expect(html).toContain('href="/store"')
  expect(html).toContain("Shop now")
})

it("explains that guest orders are not added to a new account and where to find them (QA 2026-12-08)", () => {
  const html = render([])
  expect(html).toContain("Orders placed as a guest are not added to a new account, even with the same email.")
  expect(html).toContain("Your order confirmation email has each order&#x27;s details.")
  expect(html).toContain('href="/account/orders"')
  expect(render(null)).not.toContain("guest-orders-note")
})

it("distinguishes an unavailable order read from an empty history", () => {
  const html = render(null)
  expect(html).toContain('role="alert"')
  expect(html).not.toContain("No recent orders")
})

it("renders a single greeting and one view and reorder action for a recorded order", () => {
  const order = {
    id: "order_overview",
    display_id: 42,
    status: "pending",
    fulfillment_status: "delivered",
    payment_status: "captured",
    created_at: "2026-01-10T12:00:00.000Z",
    currency_code: "usd",
    total: 25,
  } as HttpTypes.StoreOrder
  const html = render([order])

  expect(html.match(/<h1\b/g)).toHaveLength(1)
  expect(html.match(/href="\/account\/orders\/details\/order_overview"/g)).toHaveLength(1)
  expect(html).toContain("View order")
  expect(html).not.toMatch(/pending/i)
  expect(html).toContain("$25.00")
  expect(html).toMatch(/<button[^>]*class="[^"]*bg-panel text-fg[^"]*"[^>]*>Reorder<\/button>/)

  const card = renderToStaticMarkup(<OrderCard order={order} primary />)
  expect(card).toContain("View order")
  expect(card).not.toMatch(/pending/i)
  expect(card).toMatch(/<button[^>]*class="[^"]*bg-panel text-fg[^"]*"[^>]*>Reorder<\/button>/)
})

it("puts the account navigation between the greeting and order content", () => {
  const html = render([], <nav aria-label="Account tasks" />)

  expect(html).toMatch(/<\/header><nav aria-label="Account tasks"><\/nav><div[^>]*rf-account-overview-body/)
})
