/** @jest-environment jsdom */
// The step where a crypto transfer or a card is paid. It takes the place of the checkout at the same address and with the same
// title, so only its heading tells a screen reader that something else is asked for now.
import React, { act, use } from "react"
import { createRoot } from "react-dom/client"
import PaymentStep from "../index"

let loaded!: () => void
const mockFile = new Promise<void>((resolve) => { loaded = resolve })
const MockPayment = () => {
  use(mockFile)
  return <p>[the payment]</p>
}
jest.mock("next/dynamic", () => () => () => MockPayment())
jest.mock("@modules/checkout/components/octopay-theme", () => ({}))

it("takes the focus to its heading at once, and says that the payment is still loading", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  await act(async () => root.render(<><h2 id="checkout-payment-title" tabIndex={-1}>How you’ll pay</h2><PaymentStep cart={{} as never} /></>))
  expect(document.activeElement?.id).toBe("checkout-payment-title")
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Loading the payment…")
  await act(async () => loaded())
  expect(host.querySelector('[role="status"]')).toBeNull()
  expect(host.textContent).toContain("[the payment]")
  act(() => root.unmount())
  host.remove()
})
