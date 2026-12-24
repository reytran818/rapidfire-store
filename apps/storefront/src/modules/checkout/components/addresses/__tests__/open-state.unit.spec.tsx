/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import Addresses from "../index"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let step: string | null = null
const push = jest.fn()
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/us/checkout",
  useSearchParams: () => ({ get: (k: string) => (k === "step" ? step : null) }),
}))
jest.mock("@lib/bag/actions", () => ({ setAddresses: jest.fn() }))
jest.mock("@medusajs/icons", () => ({
  CheckCircleSolid: () => <span data-testid="step-done" />,
}))
jest.mock("../../shipping-address", () => function ShippingAddressMock() { return <div data-testid="shipping-fields" /> })
jest.mock("../../billing_address", () => function BillingAddressMock() { return <div /> })
jest.mock("../../submit-button", () => ({
  SubmitButton: (p: { children?: React.ReactNode; "data-testid"?: string }) => (
    <button data-testid={p["data-testid"]}>{p.children}</button>
  ),
}))

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  step = null
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (cart: unknown) =>
  act(() => {
    root.render(<Addresses stepNumber={1} cart={cart as never} customer={null} />)
  })
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`)

const freshCart = { id: "cart_1", email: null, shipping_address: { country_code: "us" }, billing_address: null }
const savedCart = {
  id: "cart_1",
  email: "shopper@example.com",
  shipping_address: { first_name: "A", last_name: "B", address_1: "1 Main St", city: "LA", postal_code: "90001", country_code: "us" },
  billing_address: { first_name: "A", last_name: "B", address_1: "1 Main St", city: "LA", postal_code: "90001", country_code: "us" },
}

describe("checkout address step", () => {
  it("opens the form with no done tick on a new cart without a step", () => {
    render(freshCart)
    expect(q("submit-address-button")).not.toBeNull()
    expect(q("step-done")).toBeNull()
    expect(q("shipping-address-summary")).toBeNull()
  })

  it("opens the form on a new cart even when another step is requested", () => {
    step = "delivery"
    render(freshCart)
    expect(q("submit-address-button")).not.toBeNull()
    expect(q("step-done")).toBeNull()
  })

  it("treats an address without an email as not saved", () => {
    render({ ...savedCart, email: null })
    expect(q("submit-address-button")).not.toBeNull()
    expect(q("step-done")).toBeNull()
  })

  it("shows the saved summary with the done tick and Edit when complete", () => {
    step = "delivery"
    render(savedCart)
    expect(q("submit-address-button")).toBeNull()
    expect(q("step-done")).not.toBeNull()
    expect(q("edit-address-button")).not.toBeNull()
  })

  it("opens the form for editing a saved address", () => {
    step = "address"
    render(savedCart)
    expect(q("submit-address-button")).not.toBeNull()
    expect(q("step-done")).toBeNull()
  })
})
