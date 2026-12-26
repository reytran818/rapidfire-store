/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { track } from "@lib/tracking/track"
import { TrackCheckoutProgress } from "../commerce-trackers"

jest.mock("@lib/tracking/track", () => ({ track: jest.fn() }))

type Props = React.ComponentProps<typeof TrackCheckoutProgress>
const props: Props = { cartId: "cart_1", items: [], value: 72.99, currency: "usd", step: "address", shippingOption: null, paymentProvider: null }
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  sessionStorage.clear()
  // The engine takes the event, so it is remembered.
  jest.mocked(track).mockReset().mockImplementation((_event, done) => done?.())
  root = createRoot(document.createElement("div"))
})
afterEach(() => act(() => root.unmount()))
const show = (more: Partial<Props> = {}) => act(() => root.render(<TrackCheckoutProgress {...props} {...more} />))
const events = () => jest.mocked(track).mock.calls.map(([event]) => event)

it("reports each part of checkout and each choice once per cart, also after a reload", () => {
  show()
  show({ step: "payment", shippingOption: "so_1", paymentProvider: "pp_cashapp_default" })
  show()
  act(() => root.render(null))
  show({ step: "payment", shippingOption: "so_1", paymentProvider: "pp_cashapp_default" })
  expect(events()).toEqual([
    { type: "checkout_step", step: "address" },
    { type: "checkout_step", step: "payment" },
    { type: "add_shipping_info", option: "so_1", items: [], value: 72.99, currency: "usd" },
    { type: "payment_method", provider: "pp_cashapp_default" },
    { type: "add_payment_info", provider: "pp_cashapp_default", items: [], value: 72.99, currency: "usd" },
  ])
})

it("reports another choice and another cart", () => {
  show({ paymentProvider: "pp_octopay_forward" })
  show({ paymentProvider: "pp_cashapp_default" })
  show({ cartId: "cart_2" })
  expect(events().filter(({ type }) => type === "payment_method")).toHaveLength(2)
  expect(events().filter(({ type }) => type === "checkout_step")).toHaveLength(2)
})

it("reports again what the engine did not take", () => {
  jest.mocked(track).mockImplementation(() => undefined)
  show()
  act(() => root.render(null))
  show()
  expect(events()).toHaveLength(2)
})

it("sends no method name that is not one", () => {
  show({ paymentProvider: "ana@example.com" })
  expect(JSON.stringify(events())).not.toContain("ana@")
})
