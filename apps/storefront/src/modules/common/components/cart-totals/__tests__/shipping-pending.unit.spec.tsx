import { renderToStaticMarkup } from "react-dom/server"
import CartTotals from "../index"

// QA 2026-12-08: the cart and early checkout showed "Shipping $0.00" and a total without shipping; choosing
// Standard Shipping then added $3.99. Before a method is chosen the summary must say shipping is still to come.

const base = { currency_code: "usd", item_total: 100, shipping_total: 0, total: 100, tax_total: 0 }
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

it("says shipping is calculated at checkout and names the total as before shipping when no method is chosen", () => {
  const html = text(renderToStaticMarkup(<CartTotals totals={{ ...base, shipping_methods: [] }} />))
  expect(html).toContain("Shipping Calculated at checkout")
  expect(html).toContain("Total before shipping")
  expect(html).not.toContain("Shipping $0.00")
})

it("shows the shipping price and the plain total once a method is chosen", () => {
  const html = text(renderToStaticMarkup(<CartTotals totals={{ ...base, shipping_total: 3.99, total: 103.99, shipping_methods: [{ id: "sm_1" }] }} />))
  expect(html).toContain("Shipping $3.99")
  expect(html).toMatch(/ Total \$103\.99/)
  expect(html).not.toContain("Total before shipping")
})

it("keeps an order's summary unchanged (orders pass no empty method list)", () => {
  const html = text(renderToStaticMarkup(<CartTotals totals={{ ...base }} />))
  expect(html).toContain("Shipping $0.00")
  expect(html).not.toContain("Calculated at checkout")
})
