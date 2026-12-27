/** @jest-environment jsdom */
import React, { act } from "react"
import type { HttpTypes } from "@medusajs/types"
import { createRoot } from "react-dom/client"
import { redirect } from "next/navigation"
import { useElements, useStripe } from "@stripe/react-stripe-js"
import PaymentButton, { CryptoPaymentButton, PlaceOrderFeedback, usePlaceOrder } from "@modules/checkout/components/payment-button"
import { isCryptoSessionVerified } from "@lib/data/cart"
import { placeOrder } from "@lib/bag/actions"

jest.mock("@modules/common/components/ui", () => ({
  Button: ({ isLoading, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { isLoading?: boolean }) => <button {...props} disabled={props.disabled || isLoading} />,
}))
jest.mock("@lib/constants", () => ({
  isOctoPayProvider: () => false, isCrypto: () => false,
  isCashAppProvider: () => false, isStripeLike: () => true,
}))
jest.mock("next/navigation", () => ({
  ...jest.requireActual("next/navigation"),
  useParams: () => ({ countryCode: "us" }),
  useSearchParams: () => new URLSearchParams(),
}))
jest.mock("@lib/bag/actions", () => ({ placeOrder: jest.fn() }))
// next/link resolves the root React copy in jest; the real link only prefixes the country code.
jest.mock("@modules/common/components/localized-client-link", () => {
  const Link = ({ href, children, ...props }: { href: string; children?: React.ReactNode }) => <a href={`/us${href}`} {...props}>{children}</a>
  Link.displayName = "LocalizedClientLink"
  return Link
})
jest.mock("@lib/data/cart", () => ({ isCryptoSessionVerified: jest.fn() }))
jest.mock("@modules/checkout/components/crypto-payment", () => () => null)
jest.mock("@modules/checkout/components/octopay-theme", () => ({}))
jest.mock("@octopay/medusa-storefront/react", () => ({ OctoPayCheckoutButton: () => null }))
jest.mock("@stripe/react-stripe-js", () => ({ useElements: jest.fn(), useStripe: jest.fn() }))

it.each(["refusal", "transport", "redirect"])("settles place-order %s without exposing transport details or swallowing navigation", async kind => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.mocked(placeOrder).mockClear()
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  let hook!: ReturnType<typeof usePlaceOrder>
  const Consumer = () => { hook = usePlaceOrder("cart_1"); return <p>{hook.errorMessage}</p> }
  let navigation: unknown
  if (kind === "redirect") {
    try { redirect("/us/order/test/confirmed") } catch (error) { navigation = error }
    jest.mocked(placeOrder).mockRejectedValue(navigation)
  } else if (kind === "transport") jest.mocked(placeOrder).mockRejectedValue(new Error("private details"))
  else jest.mocked(placeOrder).mockResolvedValue({ ok: false, outcome: "refused", message: "Please check your cart." })
  try {
    act(() => root.render(<Consumer />))
    if (kind === "redirect") {
      await expect(act(async () => { await hook.submit() })).rejects.toBe(navigation)
      expect(hook.errorMessage).toBeNull()
      await act(async () => { await hook.submit() })
      expect(placeOrder).toHaveBeenCalledTimes(1)
      expect(placeOrder).toHaveBeenCalledWith("cart_1")
    } else {
      await act(async () => { await hook.submit() })
      expect(hook.submitting).toBe(false)
      // A lost response may hide a placed order: never call it a failure or a success.
      expect(host.textContent).toBe(kind === "refusal" ? "Please check your cart." : UNCONFIRMED)
      expect(hook.unconfirmed).toBe(kind === "transport")
    }
  } finally { act(() => root.unmount()); host.remove() }
})

it("shows a fixed verification fallback on a lost poll and clears it when polling recovers", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.useFakeTimers()
  jest.mocked(isCryptoSessionVerified).mockRejectedValueOnce(new Error("private details"))
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(<CryptoPaymentButton cart={{} as HttpTypes.StoreCart} paymentSession={{ id: "test-session" } as HttpTypes.StorePaymentSession} notReady={false} />) })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Payment status unavailable. We’ll check again automatically.")
    expect(host.querySelector("button")!.disabled).toBe(true)
    jest.mocked(isCryptoSessionVerified).mockResolvedValueOnce(true)
    await act(async () => { jest.advanceTimersByTime(5000) })
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector("button")!.disabled).toBe(false)
  } finally { act(() => root.unmount()); host.remove(); jest.useRealTimers() }
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}


it.each([true, false])("serializes polls when an older result would overtake a newer result (old success: %s)", async oldSuccess => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.useFakeTimers()
  const old = deferred<boolean>()
  const next = deferred<boolean>()
  // Attach a rejection observer before settling the deliberately queued reply.
  void next.promise.catch(() => undefined)
  jest.mocked(isCryptoSessionVerified).mockReset().mockReturnValueOnce(old.promise).mockReturnValue(next.promise)
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    act(() => root.render(<CryptoPaymentButton cart={{} as HttpTypes.StoreCart} paymentSession={{ id: "test" } as HttpTypes.StorePaymentSession} notReady={false} />))
    await act(async () => { jest.advanceTimersByTime(15000) })
    // The newer reply is ready first, but its poll must wait for the old one.
    await act(async () => { if (oldSuccess) next.reject(new Error("lost")); else next.resolve(false) })
    await act(async () => { if (oldSuccess) old.resolve(false); else old.reject(new Error("obsolete")) })
    expect(isCryptoSessionVerified).toHaveBeenCalledTimes(1)
    await act(async () => { jest.advanceTimersByTime(5000) })
    expect(isCryptoSessionVerified).toHaveBeenCalledTimes(2)
    expect(!!host.querySelector('[role="alert"]')).toBe(oldSuccess)
  } finally { act(() => root.unmount()); jest.useRealTimers() }
})

it.each([true, false])("ignores a poll settled after its session changed (success: %s)", async success => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.useFakeTimers()
  const old = deferred<boolean>()
  jest.mocked(isCryptoSessionVerified).mockReset().mockReturnValueOnce(old.promise).mockResolvedValue(false)
  const host = document.createElement("div")
  const root = createRoot(host)
  const render = (id: string) => <CryptoPaymentButton cart={{} as HttpTypes.StoreCart} paymentSession={{ id } as HttpTypes.StorePaymentSession} notReady={false} />
  try {
    act(() => root.render(render("old")))
    act(() => root.render(render("new")))
    await act(async () => { if (success) old.resolve(true); else old.reject(new Error("obsolete")) })
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector("button")!.disabled).toBe(true)
    await act(async () => { jest.advanceTimersByTime(5000) })
    expect(isCryptoSessionVerified).toHaveBeenLastCalledWith("new")
  } finally { act(() => root.unmount()); jest.useRealTimers() }
})


it.each(["stripe", "elements"])("releases Place order when %s changes while confirmation is deferred", async dependency => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const old = deferred<{ error: { message: string } }>()
  const next = deferred<{ error: { type?: string; message: string } }>()
  const confirmPayment = jest.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
  const stripe = { confirmPayment } as unknown as NonNullable<ReturnType<typeof useStripe>>
  const elements = {} as NonNullable<ReturnType<typeof useElements>>
  jest.mocked(useStripe).mockReturnValue(stripe)
  jest.mocked(useElements).mockReturnValue(elements)
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const cart = {
    id: "cart_test", shipping_address: {}, billing_address: {}, email: "test@example.com",
    shipping_methods: [{}], payment_collection: { payment_sessions: [{ provider_id: "pp_stripe", status: "pending" }] },
  } as HttpTypes.StoreCart
  const render = () => root.render(<PaymentButton cart={cart} data-testid="stripe-submit" />)
  try {
    act(() => render())
    const button = () => host.querySelector("button")!
    act(() => button().click())
    expect(button().disabled).toBe(true)
    if (dependency === "stripe") jest.mocked(useStripe).mockReturnValue({ ...stripe, confirmPayment } as typeof stripe)
    else jest.mocked(useElements).mockReturnValue({ ...elements })
    act(() => render())
    expect(button().disabled).toBe(false)
    act(() => button().click())
    expect(button().disabled).toBe(true)
    await act(async () => old.resolve({ error: { message: "Obsolete refusal." } }))
    expect(button().disabled).toBe(true)
    expect(host.textContent).not.toContain("Obsolete refusal.")
    await act(async () => next.resolve({ error: { type: dependency === "stripe" ? "card_error" : undefined, message: "Please retry." } }))
    expect(button().disabled).toBe(false)
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      dependency === "stripe" ? "Please retry." : "We could not place your order. Please try again."
    )
  } finally { act(() => root.unmount()); host.remove() }
})

const UNCONFIRMED = "Your order may have gone through. Check your email and orders before trying again."

function storageSpy() {
  const writes: string[] = []
  const original = Storage.prototype.setItem
  const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
    writes.push(key)
    return original.call(this, key, value)
  })
  return { writes, restore: () => spy.mockRestore() }
}

it("retries a lost confirmation with the original cart id and never treats an unknown outcome as a refusal", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.mocked(placeOrder).mockReset()
  const storage = storageSpy()
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  let hook!: ReturnType<typeof usePlaceOrder>
  const Consumer = () => { hook = usePlaceOrder("cart_1"); return <p>{hook.errorMessage}</p> }
  let navigation: unknown
  try { redirect("/us/order/order_1/confirmed") } catch (error) { navigation = error }
  // Hop 1: the backend's answer was lost (the server reports an unknown outcome).
  jest.mocked(placeOrder).mockResolvedValueOnce({ ok: false, outcome: "unknown", message: "anything" })
  // Hop 2: the server placed the order and cleared the cart cookie, then the page body was lost.
  jest.mocked(placeOrder).mockRejectedValueOnce(new TypeError("Failed to fetch"))
  // The retry names the same cart, whose completion now returns its one order.
  jest.mocked(placeOrder).mockRejectedValueOnce(navigation)
  try {
    act(() => root.render(<Consumer />))
    await act(async () => { await hook.submit() })
    expect(host.textContent).toBe(UNCONFIRMED)
    await act(async () => { await hook.submit() })
    expect(host.textContent).toBe(UNCONFIRMED)
    await expect(act(async () => { await hook.submit() })).rejects.toBe(navigation)
    expect(jest.mocked(placeOrder).mock.calls).toEqual([["cart_1"], ["cart_1"], ["cart_1"]])
    // No recovery marker: nothing about the attempt is stored in the browser.
    expect(storage.writes).toEqual([])
  } finally { storage.restore(); act(() => root.unmount()); host.remove() }
})

it("shows the unknown outcome with a link to the orders and a Try again that retries the same cart", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.mocked(placeOrder).mockReset().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ ok: false, outcome: "unknown", message: "x" })
  const storage = storageSpy()
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const Consumer = () => {
    const order = usePlaceOrder("cart_1")
    return <>
      <button data-testid="place" onClick={order.submit}>Place order</button>
      <PlaceOrderFeedback order={order} data-testid="feedback" />
    </>
  }
  try {
    act(() => root.render(<Consumer />))
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="place"]')!.click() })
    const alert = host.querySelector('[data-testid="feedback"]')!
    expect(alert.getAttribute("role")).toBe("alert")
    expect(alert.textContent).toContain(UNCONFIRMED)
    expect(alert.textContent).not.toMatch(/failed|could not place|confirmed!/i)
    const link = alert.querySelector("a")!
    expect(link.getAttribute("href")).toBe("/us/account/orders")
    const retry = alert.querySelector<HTMLButtonElement>("[data-testid=\"order-unconfirmed-retry\"]")!
    expect(retry.textContent).toBe("Try again")
    await act(async () => { retry.click() })
    expect(jest.mocked(placeOrder).mock.calls).toEqual([["cart_1"], ["cart_1"]])
    expect(host.querySelector('[data-testid="feedback"]')!.textContent).toContain(UNCONFIRMED)
    expect(storage.writes).toEqual([])
  } finally { storage.restore(); act(() => root.unmount()); host.remove() }
})

it("shows a refusal as a plain error, without the unknown-outcome actions", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.mocked(placeOrder).mockReset().mockResolvedValue({ ok: false, outcome: "refused", message: "Please check your cart." })
  const host = document.createElement("div")
  const root = createRoot(host)
  let hook!: ReturnType<typeof usePlaceOrder>
  const Consumer = () => { hook = usePlaceOrder("cart_1"); return <PlaceOrderFeedback order={hook} data-testid="feedback" /> }
  try {
    act(() => root.render(<Consumer />))
    await act(async () => { await hook.submit() })
    const alert = host.querySelector('[data-testid="feedback"]')!
    expect(alert.textContent).toBe("Please check your cart.")
    expect(alert.querySelector("a, button")).toBeNull()
    expect(hook.unconfirmed).toBe(false)
  } finally { act(() => root.unmount()) }
})

it("ships no placement lookup or pending-order marker in the storefront", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readdirSync, readFileSync, statSync } = require("fs") as typeof import("fs")
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require("path") as typeof import("path")
  const root = join(__dirname, "../../../../..")
  const hits: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) { if (name !== "__tests__") walk(full); continue }
      if (!/\.(ts|tsx)$/.test(name)) continue
      const source = readFileSync(full, "utf8")
      if (/rf:placing-order|\/placement\b|findPlacedOrder|PendingOrder/.test(source)) hits.push(full.slice(root.length))
    }
  }
  walk(root)
  expect(hits).toEqual([])
})
