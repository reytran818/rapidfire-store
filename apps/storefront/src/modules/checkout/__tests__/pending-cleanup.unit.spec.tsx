/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import type { HttpTypes } from "@medusajs/types"
import CryptoPayment from "../components/crypto-payment"
import Shipping from "../components/shipping"
import { getOptions, getSession, selectOption, submitTx } from "../components/crypto-payment/api"
import type { CryptoSessionData } from "../components/crypto-payment/types"
import { setShippingMethod } from "@lib/bag/actions"
import { calculatePriceForShippingOption } from "@lib/data/fulfillment"

// These packages resolve the workspace root's React 18 in Jest; keep their
// rendering out of this React 19 component regression, retaining the real Button.
jest.mock("@medusajs/icons", () => ({ CheckCircleSolid: () => null, Loader: () => <span data-testid="delivery-price-loading" /> }))
jest.mock("qrcode.react", () => ({ QRCodeSVG: () => <svg /> }))
jest.mock("@headlessui/react", () => {
  const Selection = React.createContext({ value: "", onChange: (_value: string) => {} })
  return {
    RadioGroup: ({ value, onChange, children }: { value: string; onChange: (value: string) => void; children: React.ReactNode }) => <Selection.Provider value={{ value, onChange }}>{children}</Selection.Provider>,
    Radio: ({ value, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { value: string }) => {
      const select = React.useContext(Selection)
      return <button {...props} role="radio" aria-checked={select.value === value} onClick={() => select.onChange(value)}>{children}</button>
    },
  }
})

let step = "delivery"
const push = jest.fn()
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams({ step }),
  usePathname: () => "/us/checkout",
  useRouter: () => ({ push }),
}))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => jest.fn() }))
jest.mock("../components/crypto-payment/api", () => ({
  getOptions: jest.fn(), getSession: jest.fn(), selectOption: jest.fn(), submitTx: jest.fn(),
}))
jest.mock("@lib/bag/actions", () => ({ setShippingMethod: jest.fn() }))
jest.mock("@lib/data/fulfillment", () => ({ calculatePriceForShippingOption: jest.fn() }))

let host: HTMLDivElement
let root: Root
const cart = {
  id: "cart_test", currency_code: "usd", total: 30,
  shipping_methods: [{ shipping_option_id: "ship_first" }],
} as HttpTypes.StoreCart
const methods = [
  { id: "ship_first", name: "Standard", price_type: "flat", amount: 0 },
  { id: "ship_next", name: "Express", price_type: "flat", amount: 5 },
] as HttpTypes.StoreCartShippingOption[]
const data = (): CryptoSessionData => ({
  chain: "example", token: "example", symbol: "TEST", decimals: 6,
  address: "test-payment-address", contract_address: null,
  amount: "30000001", amount_display: "30.000001", amount_usd_cents: "3000",
  price_usd: null, required_confirmations: 2,
  quoted_at: new Date(Date.now() - 1000).toISOString(),
  expires_at: new Date(Date.now() + 2000).toISOString(),
  payment_uri: "test:payment", explorer_tx_url: "https://example.com/tx/",
  tx: null, verification: null,
})
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const button = (testId: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!
const submit = () => act(() => {
  host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
})
function enterHash() {
  const input = host.querySelector<HTMLInputElement>('[name="tx_hash"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "test-hash")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.resetAllMocks()
  jest.useFakeTimers()
  step = "delivery"
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  jest.mocked(getOptions).mockResolvedValue({ ok: true, status: 200, body: { options: [] } })
  jest.mocked(getSession).mockResolvedValue({ ok: false, status: 503, body: null })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  jest.useRealTimers()
})

it.each(["refusal", "success"])("serializes requoting when a deferred verification outlives quote expiry (%s)", async outcome => {
  const old = deferred<Awaited<ReturnType<typeof submitTx>>>()
  jest.mocked(submitTx).mockReturnValueOnce(old.promise).mockResolvedValue({ ok: false, status: 503, body: null, message: "Retry verification." })
  const quote = data()
  await act(async () => root.render(<CryptoPayment cart={cart} paymentSession={{ id: "session_test", data: quote } as unknown as HttpTypes.StorePaymentSession} />))
  enterHash()
  submit()
  expect(submitTx).toHaveBeenCalledTimes(1)
  act(() => jest.advanceTimersByTime(3000))
  expect(button("crypto-refresh-quote").disabled).toBe(true)
  act(() => button("crypto-refresh-quote").click())
  expect(selectOption).not.toHaveBeenCalled()
  await act(async () => old.resolve(outcome === "success"
    ? { ok: true, status: 200, body: { state: "invalid", payment_session: { id: "session_test", data: quote } } }
    : { ok: false, status: 503, body: null, message: "Retry verification." }))
  expect(button("crypto-refresh-quote").disabled).toBe(false)
  jest.mocked(selectOption).mockResolvedValue({ ok: true, status: 200, body: { payment_session: { id: "session_test", data: data() } } })
  await act(async () => button("crypto-refresh-quote").click())
  expect(button("crypto-verify-button").disabled).toBe(false)
  submit()
  await act(async () => undefined)
  expect(submitTx).toHaveBeenCalledTimes(2)
  expect(button("crypto-verify-button").disabled).toBe(false)
})

it.each(["success", "refusal", "rejection"].flatMap(outcome => [
  { outcome, wasPickup: false, choosePickup: false },
  { outcome, wasPickup: false, choosePickup: true },
  { outcome, wasPickup: true, choosePickup: false },
]))("reconciles shipping selection and pickup mode after leaving Delivery, settling $outcome and reopening (wasPickup=$wasPickup, choosePickup=$choosePickup)", async ({ outcome, wasPickup, choosePickup }) => {
  const old = deferred<Awaited<ReturnType<typeof setShippingMethod>>>()
  jest.mocked(setShippingMethod).mockReturnValueOnce(old.promise)
  const pickup = { id: "pickup", name: "Pickup", price_type: "flat", amount: 0, service_zone: { fulfillment_set: { type: "pickup" } } }
  const available = [...methods, pickup] as HttpTypes.StoreCartShippingOption[]
  const serverCart = { ...cart, shipping_methods: [{ shipping_option_id: wasPickup ? "pickup" : "ship_first" }] } as HttpTypes.StoreCart
  const render = () => root.render(<Shipping stepNumber={2} cart={serverCart} availableShippingMethods={available} />)
  const radio = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(option => option.textContent?.includes(name))!
  await act(async () => render())
  act(() => radio(choosePickup ? "Pick up your order" : "Express").click())
  expect(button("submit-delivery-option-button").disabled).toBe(true)
  step = "address"
  act(() => render())
  await act(async () => {
    if (outcome === "rejection") old.reject(new Error("obsolete request"))
    else old.resolve(outcome === "success" ? { ok: true, data: undefined } : { ok: false, message: "Obsolete refusal." })
  })
  step = "delivery"
  act(() => render())
  expect(button("submit-delivery-option-button").disabled).toBe(false)
  expect(host.textContent).not.toContain("Obsolete refusal.")
  expect(radio("Pick up your order").getAttribute("aria-checked")).toBe(String(wasPickup))
  expect(radio("Standard").getAttribute("aria-checked")).toBe(String(!wasPickup))
  expect(radio("Express").getAttribute("aria-checked")).toBe("false")
  act(() => button("submit-delivery-option-button").click())
  expect(push).toHaveBeenCalledWith("/us/checkout?step=age", { scroll: false })
})


it.each(["refusal", "rejection"])("keeps calculated-price reads usable after a shipping selection %s", async outcome => {
  const old = deferred<Awaited<ReturnType<typeof calculatePriceForShippingOption>>>()
  jest.mocked(calculatePriceForShippingOption).mockReturnValueOnce(old.promise)
  if (outcome === "rejection") jest.mocked(setShippingMethod).mockRejectedValueOnce(new Error("lost selection"))
  else jest.mocked(setShippingMethod).mockResolvedValueOnce({ ok: false, message: "Choose another method." })
  jest.mocked(setShippingMethod).mockResolvedValue({ ok: true, data: undefined })
  const available = [...methods, { id: "ship_calculated", name: "Calculated", price_type: "calculated" }] as HttpTypes.StoreCartShippingOption[]
  await act(async () => root.render(<Shipping stepNumber={2} cart={cart} availableShippingMethods={available} />))
  expect(host.querySelector('[data-testid="delivery-price-loading"]')).not.toBeNull()
  await act(async () => host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1].click())
  await act(async () => old.resolve({ id: "ship_calculated", amount: 7 } as HttpTypes.StoreCartShippingOption))
  expect(host.querySelector('[data-testid="delivery-price-loading"]')).toBeNull()
  const calculated = host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[2]
  expect(calculated.textContent).toContain("$7.00")
  expect(calculated.disabled).toBe(false)
  await act(async () => calculated.click())
  expect(setShippingMethod).toHaveBeenLastCalledWith({ cartId: cart.id, shippingMethodId: "ship_calculated" })
  expect(calculated.getAttribute("aria-checked")).toBe("true")
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(button("submit-delivery-option-button").disabled).toBe(false)
})

it.each(["refusal", "rejection"])("keeps the shipping selection %s visible when an older price request rejects", async outcome => {
  const old = deferred<Awaited<ReturnType<typeof calculatePriceForShippingOption>>>()
  jest.mocked(calculatePriceForShippingOption).mockReturnValueOnce(old.promise)
  const selectionError = outcome === "refusal"
    ? "Choose another method."
    : "We could not set the delivery method. Please try again."
  if (outcome === "rejection") jest.mocked(setShippingMethod).mockRejectedValueOnce(new Error("lost selection"))
  else jest.mocked(setShippingMethod).mockResolvedValueOnce({ ok: false, message: selectionError })
  const available = [...methods, { id: "ship_calculated", name: "Calculated", price_type: "calculated" }] as HttpTypes.StoreCartShippingOption[]
  await act(async () => root.render(<Shipping stepNumber={2} cart={cart} availableShippingMethods={available} />))
  expect(calculatePriceForShippingOption).toHaveBeenCalledWith("ship_calculated", cart.id)
  expect(host.querySelector('[data-testid="delivery-price-loading"]')).not.toBeNull()
  await act(async () => host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1].click())
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(selectionError)
  await act(async () => old.reject(new Error("lost price request")))
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(selectionError)
  expect(host.querySelector('[data-testid="delivery-price-loading"]')).toBeNull()
  const options = host.querySelectorAll<HTMLButtonElement>('[role="radio"]')
  expect(options[0].getAttribute("aria-checked")).toBe("true")
  expect(options[2].disabled).toBe(true)
  expect(button("submit-delivery-option-button").disabled).toBe(false)
})

it("clears a pricing error when refreshed delivery prices load successfully", async () => {
  jest.mocked(calculatePriceForShippingOption).mockRejectedValueOnce(new Error("lost price request"))
  const available = [...methods, { id: "ship_calculated", name: "Calculated", price_type: "calculated" }] as HttpTypes.StoreCartShippingOption[]
  await act(async () => root.render(<Shipping stepNumber={2} cart={cart} availableShippingMethods={available} />))
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("We could not load delivery prices. Please try again.")
  jest.mocked(calculatePriceForShippingOption).mockResolvedValueOnce({ id: "ship_calculated", amount: 7 } as HttpTypes.StoreCartShippingOption)
  await act(async () => root.render(<Shipping stepNumber={2} cart={cart} availableShippingMethods={[...available]} />))
  expect(host.querySelector('[role="alert"]')).toBeNull()
  const calculated = host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[2]
  expect(calculated.textContent).toContain("$7.00")
  expect(calculated.disabled).toBe(false)
})
