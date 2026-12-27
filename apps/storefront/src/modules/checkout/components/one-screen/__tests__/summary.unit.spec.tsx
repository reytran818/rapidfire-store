/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { CheckoutTotals } from "@lib/util/checkout-view"
import Summary from "../summary"

const totals: CheckoutTotals = {
  currency_code: "usd", total: 72.99, item_total: 60, shipping_total: 12.99, tax_total: 0, discount_total: 0, credit_lines: [],
  shipping_methods: [{ shipping_option_id: "so_1" }],
}
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const show = (more: Partial<CheckoutTotals> = {}, count = 2) => act(() => root.render(<Summary totals={{ ...totals, ...more }} count={count}><p>Blue Dream</p></Summary>))
const toggle = () => host.querySelector<HTMLButtonElement>('[data-testid="checkout-summary-toggle"]')!
const panel = () => document.getElementById("checkout-summary")!
const classes = () => panel().className.split(" ")

it("is folded on phones with the number of items and the total in sight, and opens on a tap", () => {
  show()
  expect(toggle().textContent).toBe("Your order 2 items$72.99")
  expect(toggle().getAttribute("aria-expanded")).toBe("false")
  expect(toggle().getAttribute("aria-controls")).toBe(panel().id)
  expect(classes()).toContain("hidden")
  act(() => toggle().click())
  expect(toggle().getAttribute("aria-expanded")).toBe("true")
  expect(classes()).not.toContain("hidden")
  act(() => toggle().click())
  expect(classes()).toContain("hidden")
})

it("is always open beside the form on a wide screen, without a button", () => {
  show()
  expect(classes()).toContain("desktop:grid")
  expect(toggle().className).toContain("desktop:hidden")
})

it("holds the items and every cost, and follows a new total while it is open", () => {
  show()
  act(() => toggle().click())
  expect(panel().textContent).toContain("Blue Dream")
  expect(panel().textContent).toContain("$12.99")
  show({ total: 85, shipping_total: 25 })
  expect(toggle().getAttribute("aria-expanded")).toBe("true")
  expect(panel().textContent).toContain("$25.00")
  expect(toggle().textContent).toContain("$85.00")
})

it("says 1 item", () => {
  show({}, 1)
  expect(toggle().textContent).toContain("1 item$")
})
