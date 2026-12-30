import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { HttpTypes } from "@medusajs/types"

import Overview, { History } from "../index"
import { dashboardOrders } from "../dashboard"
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
  renderToStaticMarkup(<Overview customer={null} navigation={navigation}><History history={dashboardOrders(orders)} /></Overview>)

it("shows a browse action for an empty order history", () => {
  const html = render([])
  expect(html).toContain("No recent orders on this account")
  expect(html).toContain('href="/store"')
  expect(html).toContain("Browse the menu")
})

it("explains that guest orders are not added to a new account and where to find them (QA 2026-12-08)", () => {
  const html = render([])
  expect(html).toContain("Orders placed as a guest are not added to this account.")
  expect(html).toContain("Order transfers</a>.")
  expect(html).toContain('href="/account/orders"')
  expect(render(null)).not.toContain("guest-orders-note")
})

it("distinguishes an unavailable order read from an empty history", () => {
  const html = render(null)
  expect(html).toContain('role="alert"')
  expect(html).not.toContain("No recent orders on this account")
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
  expect(html).toMatch(/<button[^>]*class="[^"]*bg-panel text-fg[^"]*"[^>]*>Buy all again<\/button>/)

  expect(html).toContain('aria-label="Buy all again from order #42"')

  const card = renderToStaticMarkup(<OrderCard order={order} primary />)
  expect(card).toContain("View order")
  expect(card).not.toMatch(/pending/i)
  expect(card).toMatch(/<button[^>]*class="[^"]*bg-panel text-fg[^"]*"[^>]*>Add to cart<\/button>/)
})

it("puts the account navigation after the greeting and order content on phones", () => {
  const html = render([], <nav aria-label="Account tasks" />)

  expect(html).toMatch(/<\/header><div[^>]*rf-account-overview-body.*<nav aria-label="Account tasks"><\/nav>/)
})

it("shows one active receipt, names both states and keeps the other orders separate", () => {
  const order = {
    id: "open",
    display_id: 17,
    status: "pending",
    payment_status: "authorized",
    fulfillment_status: "partially_shipped",
    currency_code: "usd",
    total: 24,
  } as HttpTypes.StoreOrder
  const html = render([order, { ...order, id: "other", display_id: 16 }])
  expect(html.match(/data-testid="order-wrapper"/g)).toHaveLength(2)
  expect(html.match(/aria-label="Order progress"/g)).toHaveLength(1)
  expect(html.match(/data-complete="true"/g)).toHaveLength(1)
  expect(html).toContain("Partly shipped")
  expect(html).toContain("Payment authorized")
  expect(html).not.toContain("% completed")
})

it("leaves independent product cards visible on a failed order read", () => {
  const html = renderToStaticMarkup(<History history={null} buyAgain={<div>Buy it again</div>} />)
  expect(html).toContain("Buy it again")
  expect(html).toContain("Orders didn’t load")
  expect(html).not.toContain("No recent orders")
})

it("orders and hides dashboard blocks without duplicating receipts", () => {
  const order = { id: "open", display_id: 1, currency_code: "usd", total: 12 } as HttpTypes.StoreOrder
  const history = dashboardOrders([order, { ...order, id: "prior", status: "completed" }])
  const html = renderToStaticMarkup(
    <History history={history} blocks={["recent", "buyAgain", "recent"]} buyAgain="Buy it again" credit="Credit" />
  )
  expect(html).toMatch(/Recent orders.*Buy it again/)
  expect(html).not.toContain("Order progress")
  expect(html).not.toContain("Credit")
  expect(html.match(/data-testid="order-wrapper"/g)).toHaveLength(1)
})

it("keeps the default order of dashboard blocks", () => {
  const order = { id: "open", currency_code: "usd", total: 12 } as HttpTypes.StoreOrder
  const history = dashboardOrders([order, { ...order, id: "prior", status: "completed" }])
  expect(renderToStaticMarkup(
    <History history={history} buyAgain="Buy it again" credit="Credit" suggestions="Suggestions" />
  )).toMatch(/Order progress.*Buy it again.*Recent orders.*Credit.*Suggestions/)
})
