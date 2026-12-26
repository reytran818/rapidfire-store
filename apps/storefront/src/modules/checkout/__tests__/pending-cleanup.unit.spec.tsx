/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import type { HttpTypes } from "@medusajs/types"
import CryptoPayment from "../components/crypto-payment"
import { getOptions, getSession, selectOption, submitTx } from "../components/crypto-payment/api"
import type { CryptoSessionData } from "../components/crypto-payment/types"

// These packages resolve the workspace root's React 18 in Jest; keep their
// rendering out of this React 19 component regression, retaining the real Button.
jest.mock("@medusajs/icons", () => ({ CheckCircleSolid: () => null, Loader: () => null }))
jest.mock("qrcode.react", () => ({ QRCodeSVG: () => <svg /> }))
jest.mock("@lib/revalidation/route-refresh", () => ({ useRouteRefresh: () => jest.fn() }))
jest.mock("../components/crypto-payment/api", () => ({
  getOptions: jest.fn(), getSession: jest.fn(), selectOption: jest.fn(), submitTx: jest.fn(),
}))

let host: HTMLDivElement
let root: Root
const cart = {
  id: "cart_test", currency_code: "usd", total: 30,
  shipping_methods: [{ shipping_option_id: "ship_first" }],
} as HttpTypes.StoreCart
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
