/** @jest-environment jsdom */
// The press itself, below the screen: what Next gets, and that one answer counts once.
import React, { act, Suspense, use, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { redirect } from "next/navigation"
import { submitCheckout } from "@lib/bag/actions"
import { track } from "@lib/tracking/track"
import { useOrderPress } from "../use-order-press"

jest.mock("@lib/bag/actions", () => ({ submitCheckout: jest.fn() }))
jest.mock("@lib/tracking/track", () => ({ track: jest.fn() }))

type Answer = Parameters<Parameters<typeof submitCheckout>[1]>[0]
const input = { cartId: "cart_1", fields: {}, shownTotal: 10, shownGoods: "variant_1:1" }
const NOT_OPENED = "Payment page didn’t open. Check your connection and try again."
const onFieldErrors = jest.fn()
const onSignedOut = jest.fn()

let root: Root
let order: ReturnType<typeof useOrderPress>
/** Next's router in small: the page that is there stays until the next one has loaded. */
let arrive: () => void
/** The rest of the answer to a press: this page, sent once more. */
let drawAgain: () => void
const Consumer = () => {
  const [next, setNext] = useState<Promise<void> | null>(null)
  const [page, setPage] = useState({})
  if (next) use(next)
  drawAgain = () => setPage({})
  order = useOrderPress({
    page,
    onFieldErrors,
    onSignedOut,
    onPaymentStep: () => setNext(new Promise((resolve) => { arrive = resolve })),
  })
  return null
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.clearAllMocks()
  root = createRoot(document.createElement("div"))
  act(() => root.render(<Suspense><Consumer /></Suspense>))
})
afterEach(() => {
  act(() => root.unmount())
  window.history.replaceState(null, "", "/")
})

const answered = (answer: Answer) =>
  jest.mocked(submitCheckout).mockImplementation(async (_input, onResult) => { onResult(answer); return answer })

it("hands the redirect of a placed order to Next and stays locked", async () => {
  let navigation: unknown
  try { redirect("/us/order/order_1/confirmed") } catch (error) { navigation = error }
  jest.mocked(submitCheckout).mockRejectedValue(navigation)
  // Next's router listens for exactly this error, so it must get out.
  let out: unknown
  await act(async () => { await order.place(input).catch((error) => { out = error }) })
  expect(out).toBe(navigation)
  expect(order).toMatchObject({ submitting: true, errorMessage: null, unconfirmed: false })
  await act(async () => { await order.place(input) })
  expect(submitCheckout).toHaveBeenCalledTimes(1)
})

it("goes on to the payment step at once, whatever becomes of the cart read after the answer, and stays locked on the way", async () => {
  jest.mocked(submitCheckout).mockImplementation(async (_input, onResult) => {
    onResult({ ok: true })
    throw new TypeError("Failed to fetch")
  })
  await act(async () => { await order.place(input) })
  expect(arrive).toBeDefined()
  expect(order).toMatchObject({ submitting: true, errorMessage: null, unconfirmed: false })

  // The checkout came back instead, because the cart changed in another tab for example.
  await act(async () => arrive())
  expect(order).toMatchObject({ submitting: false, errorMessage: NOT_OPENED, unconfirmed: false })
  await act(async () => { await order.place(input) })
  expect(submitCheckout).toHaveBeenCalledTimes(2)
})

it("tells apart a press that was stopped, a refusal and an answer that got lost", async () => {
  jest.mocked(submitCheckout).mockRejectedValue(new TypeError("Failed to fetch"))
  await act(async () => { await order.place(input) })
  expect(order).toMatchObject({ submitting: false, errorMessage: null, unconfirmed: true })
  answered({ ok: false, outcome: "stopped", message: "Your total changed." })
  await act(async () => { await order.place(input) })
  expect(order).toMatchObject({ submitting: false, errorMessage: "Your total changed.", unconfirmed: true })
  answered({ ok: false, outcome: "refused", message: "Please check your cart." })
  await act(async () => { await order.place(input) })
  expect(order).toMatchObject({ submitting: false, errorMessage: "Please check your cart.", unconfirmed: false })
})

it("says after fifteen seconds that it takes long, until there is an answer", async () => {
  jest.useFakeTimers()
  try {
    let answer!: (answer: Answer) => void
    jest.mocked(submitCheckout).mockImplementation((_input, onResult) => new Promise(() => { answer = onResult }))
    act(() => { void order.place(input) })
    act(() => { jest.advanceTimersByTime(14_999) })
    expect(order.slow).toBe(false)
    act(() => { jest.advanceTimersByTime(1) })
    expect(order).toMatchObject({ slow: true, submitting: true })
    act(() => answer({ ok: false, outcome: "refused", message: "Please check your cart." }))
    expect(order).toMatchObject({ slow: false, submitting: false })
  } finally { jest.useRealTimers() }
})

// An iPhone cuts off what is still arriving when a page is left, and shows an error page then.
it("leaves for Main Store's page once this page is here and drawn again, after two seconds at most", async () => {
  jest.useFakeTimers()
  try {
    // jsdom can follow no other change of the address than this one, so the page stays.
    answered({ ok: true, url: `${window.location.href}#pay` })
    await act(async () => { await order.place(input) })
    act(() => { jest.advanceTimersByTime(1999) })
    expect(window.location.hash).toBe("")
    expect(order).toMatchObject({ submitting: true, errorMessage: null })
    act(() => drawAgain())
    expect(window.location.hash).toBe("#pay")
    expect(order).toMatchObject({ submitting: true, errorMessage: null })
    // Once: what is drawn later changes nothing.
    window.history.replaceState(null, "", "/")
    act(() => drawAgain())
    act(() => { jest.advanceTimersByTime(2000) })
    expect(window.location.hash).toBe("")

    act(() => { jest.advanceTimersByTime(60_000) })
    await act(async () => { await order.place(input) })
    act(() => { jest.advanceTimersByTime(1999) })
    expect(window.location.hash).toBe("")
    act(() => { jest.advanceTimersByTime(1) })
    expect(window.location.hash).toBe("#pay")
  } finally { jest.useRealTimers() }
})

it("lets the shopper press again when Main Store's page does not come", async () => {
  jest.useFakeTimers()
  try {
    answered({ ok: true, url: `${window.location.href}#pay` })
    await act(async () => { await order.place(input) })
    act(() => drawAgain())
    act(() => { jest.advanceTimersByTime(14_999) })
    expect(order).toMatchObject({ submitting: true, errorMessage: null })
    act(() => { jest.advanceTimersByTime(1) })
    expect(order).toMatchObject({ submitting: false, errorMessage: NOT_OPENED, unconfirmed: false })
    // No order was refused, so it is counted as something else.
    expect(jest.mocked(track).mock.calls).toEqual([[{ type: "order_error", kind: "payment_page" }]])

    // Not when the shopper was away and came back: the browser shows this page as it was left.
    window.history.replaceState(null, "", "/")
    await act(async () => { await order.place(input) })
    act(() => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })) })
    expect(order).toMatchObject({ submitting: false, errorMessage: null })
    act(() => drawAgain())
    act(() => { jest.advanceTimersByTime(60_000) })
    expect(order.errorMessage).toBeNull()
    expect(window.location.hash).toBe("")
  } finally { jest.useRealTimers() }
})

it.each(["before", "after"])("does not fetch a shopper back to pay who left %s the answer was there", async (when) => {
  jest.useFakeTimers()
  try {
    let answer!: (answer: Answer) => void
    jest.mocked(submitCheckout).mockImplementation((_input, onResult) => new Promise(() => { answer = onResult }))
    act(() => { void order.place(input) })
    const url = `${window.location.href}#pay`
    if (when === "after") act(() => answer({ ok: true, url }))
    act(() => root.unmount())
    if (when === "before") answer({ ok: true, url })
    jest.advanceTimersByTime(60_000)
    expect(window.location.hash).toBe("")
  } finally { jest.useRealTimers() }
})

it("passes on that the sign-in ran out, without a message of its own", async () => {
  answered({ ok: false, outcome: "stopped", message: "", signIn: true })
  await act(async () => { await order.place(input) })
  expect(onSignedOut).toHaveBeenCalledTimes(1)
  expect(order).toMatchObject({ submitting: false, errorMessage: null })
})

it("counts a failure by its kind and never sends its text", async () => {
  answered({ ok: false, outcome: "refused", message: "Blue Dream is no longer available." })
  await act(async () => { await order.place(input) })
  jest.mocked(submitCheckout).mockRejectedValue(new TypeError("Failed to fetch"))
  await act(async () => { await order.place(input) })
  expect(jest.mocked(track).mock.calls).toEqual([[{ type: "order_error", kind: "place_order" }], [{ type: "order_error", kind: "place_order" }]])
})

it("passes errors of fields on, without a message of its own", async () => {
  answered({ ok: false, outcome: "stopped", message: "", errors: { email: "Enter your email." } })
  await act(async () => { await order.place(input) })
  expect(onFieldErrors).toHaveBeenCalledWith({ email: "Enter your email." })
  expect(order).toMatchObject({ submitting: false, errorMessage: null })
  expect(track).not.toHaveBeenCalled()
})
