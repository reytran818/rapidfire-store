/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import Payment from "../index"

jest.mock("@medusajs/icons", () => ({ CreditCard: () => <svg />, CurrencyDollar: () => <svg />, CheckCircleSolid: () => <svg /> }))
jest.mock("@octopay/medusa-storefront", () => ({ isOctoPayProvider: (id?: string | null) => !!id?.startsWith("pp_octopay") }))

// Headless UI resolves the root React 18 install in this workspace; isolate its DOM boundary from React 19.
jest.mock("@headlessui/react", () => ({
  RadioGroup: ({ children }: { children: React.ReactNode }) => <div role="radiogroup">{children}</div>,
  Radio: ({ children }: { children: React.ReactNode }) => <div role="radio" aria-checked={false}>{children}</div>,
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("step=payment"),
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  usePathname: () => "/us/checkout",
}))
jest.mock("@lib/bag/actions", () => ({ initiatePaymentSession: jest.fn(), setPaymentMethodPricing: jest.fn() }))
jest.mock("@modules/checkout/components/payment-wrapper/stripe-wrapper", () => ({
  StripeContext: React.createContext(false),
}))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const render = (methods: string[]) => act(() => root.render(
  <Payment
    stepNumber={4}
    cart={{ id: "cart_1", total: 100, payment_collection: { payment_sessions: [] } } as never}
    ageVerified
    availablePaymentMethods={methods.map((id) => ({ id }))}
    pricingRules={{ crypto_discount_percent: 5, cashapp_fee_percent: null, first_order_free_shipping: null }}
  />
))

it("offers no crypto or discount copy when the backend region lists only Cash App", () => {
  render(["pp_cashapp_default"])
  expect(host.querySelectorAll('[role="radio"]')).toHaveLength(1)
  expect(host.textContent).toContain("Cash App")
  expect(host.textContent).not.toMatch(/crypto|5% off/i)
})
it("offers crypto only after the backend region lists it", () => {
  render(["pp_cashapp_default", "pp_crypto_default"])
  expect(host.querySelectorAll('[role="radio"]')).toHaveLength(2)
  expect(host.textContent).toContain("Crypto (5% off)")
})
