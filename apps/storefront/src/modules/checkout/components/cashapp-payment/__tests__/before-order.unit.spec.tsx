/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { CashAppCheckoutNote } from "../checkout-note"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// QA 2026-12-25: the biggest button of the last checkout step was "Open Cash App", above "Place order". Whoever pressed
// it first paid without an order, with a note that belongs to no order.
const session = (data: object) => ({ id: "payses_1", provider_id: "pp_cashapp_default", data }) as never
const data = {
  cashtag: "ExampleTag",
  amount: "80.99",
  reference: "RF-7K2Q",
  pay_url: "https://cash.app/$ExampleTag/80.99",
  recipient_name: "Example",
  expires_at: "2026-12-27T05:26:00.000Z",
}
const shown = (sessionData: object) => {
  const page = document.createElement("div")
  act(() => createRoot(page).render(<CashAppCheckoutNote paymentSession={session(sessionData)} />))
  return page
}

it("says what comes next and the amount, and offers no way to pay before there is an order", () => {
  const page = shown(data)
  expect(page.textContent).toContain("Place your order first")
  expect(page.textContent).toContain("$80.99")
  expect(page.textContent).toContain("Pay by Sat, Dec 26, 9:26 PM PST. Unpaid orders are canceled after that.")
  expect(page.textContent).not.toMatch(/ExampleTag|RF-7K2Q/)
  expect(page.querySelectorAll("a, button, svg")).toHaveLength(0)
})

it("leaves out the deadline when there is none", () => {
  expect(shown({ ...data, expires_at: null }).textContent).toMatch(/ship once it arrives\.$/)
})

it.each(["cashtag", "amount", "reference", "pay_url"])("asks for another way to pay when the shop has no %s", (key) => {
  expect(shown({ ...data, [key]: undefined }).querySelector('[role="alert"]')?.textContent).toContain("choose another payment method")
})
