/** @jest-environment jsdom */
// The checkout screen as a shopper uses it: type, pick, tick, press. Only the server actions, the router and the tracker are
// stand-ins; the rules, the fields and the feedback are the real ones.
import fs from "node:fs"
import path from "node:path"
import { redirect } from "next/navigation"
import React, { act } from "react"
import { createRoot, hydrateRoot, type Root } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { saveCheckout, setPaymentMethodPricing, submitCheckout } from "@lib/bag/actions"
import { signInAgain } from "@lib/data/customer"
import { tapTick } from "@lib/motion/tap-tick"
import { track } from "@lib/tracking/track"
import { savableFields, type FieldErrors } from "@lib/util/checkout-fields"
import { cartGoods, checkoutDetails, checkoutTotals, heldFields, type PaymentChoice } from "@lib/util/checkout-view"
import { ORDER_UNCONFIRMED } from "@lib/util/order-outcome"
import { MAIN_STORE } from "@lib/util/payment-provider"
import type { HttpTypes } from "@medusajs/types"
import CheckoutScreen, { type CheckoutScreenProps } from ".."
import { leave } from "../entries"

jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))
const push = jest.fn()
const refresh = jest.fn()
jest.mock("next/navigation", () => ({
  ...jest.requireActual("next/navigation"),
  useRouter: () => ({ push: (...args: unknown[]) => push(...args), refresh: () => refresh() }),
  usePathname: () => "/us/checkout",
}))
jest.mock("../../delivery-window", () => function DeliveryWindowMock(p: { stepNumber: number; hasAddress: boolean; availability: { selected: { start: string } | null } }) {
  return (
    <>
      <h3 id="delivery-window-heading" tabIndex={-1} data-testid="window">{`${p.stepNumber} ${p.hasAddress}`}</h3>
      <input type="hidden" name="delivery_window" value={p.availability.selected?.start ?? ""} />
    </>
  )
})
jest.mock("@lib/data/customer", () => ({ signInAgain: jest.fn(async () => undefined) }))
jest.mock("@lib/motion/tap-tick", () => ({ tapTick: jest.fn() }))
jest.mock("@lib/bag/actions", () => ({ saveCheckout: jest.fn(), submitCheckout: jest.fn(), setPaymentMethodPricing: jest.fn(), placeOrder: jest.fn() }))
jest.mock("@lib/tracking/track", () => ({ track: jest.fn((_event: unknown, done?: () => void) => done?.()) }))
jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
// next/link resolves the root React copy in jest; the real link only prefixes the country code.
jest.mock("@modules/common/components/localized-client-link", () => function LinkMock({ href, children, ...props }: { href: string; children?: React.ReactNode }) {
  return <a href={`/us${href}`} {...props}>{children}</a>
})

type Answer = Parameters<Parameters<typeof submitCheckout>[1]>[0]

const countries = [{ iso_2: "us", display_name: "United States" }]
const newCart = {
  id: "cart_1", currency_code: "usd", total: 60, item_total: 60, shipping_total: 0,
  region: { countries }, shipping_address: { country_code: "us" }, shipping_methods: [], items: [],
}
const home = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "Apt 4", postal_code: "90001", city: "Los Angeles", country_code: "us", province: "CA" }
const work = { ...home, address_1: "1 Main St", address_2: "", city: "Las Vegas", province: "NV", postal_code: "89101", phone: "3105550100" }
const customer = {
  id: "cus_ana",
  email: "ana@example.com",
  addresses: [{ id: "addr_home", ...home }, { id: "addr_work", ...work, is_default_shipping: true }, { id: "addr_ph", ...home, country_code: "ph" }],
}
const standard = { id: "so_standard", name: "Standard Shipping", amount: 12.99, place: null, available: true }
const express = { id: "so_express", name: "Express", amount: 25, place: null, available: true }
const cashApp: PaymentChoice = { id: "pp_cashapp_default", name: "Cash App", mark: null, note: "Place your order, then check the next page for the amount and note. Pay once in Cash App. We ship once our team confirms your payment.", line: null }
const mainStore: PaymentChoice = { id: MAIN_STORE, name: "Main Store", mark: null, note: "Pay on Main Store. Come back here to check your order.", line: null }

const propsOf = (cart: object, more: Partial<CheckoutScreenProps> = {}, customer: unknown = null): CheckoutScreenProps => {
  const full = { ...newCart, ...cart } as unknown as HttpTypes.StoreCart
  return {
    cartId: full.id,
    owner: (customer as { id: string } | null)?.id ?? "",
    details: checkoutDetails(full, customer as never),
    held: savableFields(heldFields(full)),
    goods: cartGoods(full),
    totals: checkoutTotals(full),
    deliveries: [standard, express],
    windows: { enabled: false, selected: null, windows: [], message: null } as unknown as CheckoutScreenProps["windows"],
    payments: [cashApp],
    partial: false,
    payWith: (more.payments ?? [cashApp])[0]?.id ?? "",
    tracked: [],
    count: 2,
    items: <p>Blue Dream</p>,
    codes: null,
    ...more,
  }
}

let host: HTMLDivElement
let root: Root
let answers: Array<(answer: Answer) => void>
/** What the next presses are answered with; a press without one stays open. */
const answerWith = (...next: Answer[]) =>
  jest.mocked(submitCheckout).mockImplementation(((_input: unknown, onResult: (answer: Answer) => void) => {
    const answer = next.shift()
    if (answer) return Promise.resolve(onResult(answer))
    return new Promise((resolve) => { answers.push((late) => { onResult(late); resolve(late) }) })
  }) as never)

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as never
  Element.prototype.scrollIntoView = jest.fn()
  jest.useFakeTimers()
  jest.clearAllMocks()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/us/checkout")
  answers = []
  jest.mocked(saveCheckout).mockResolvedValue({ ok: true })
  jest.mocked(setPaymentMethodPricing).mockResolvedValue({ ok: true, data: undefined })
  answerWith()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  // The next test is another shopper.
  leave(document.createElement("form"), { cartId: "", owner: "" }, {} as never, [], {}, "")
  host.remove()
  jest.useRealTimers()
})

/** As the development server draws it. */
let strict = false
const open = async (cart: object = {}, more: Partial<CheckoutScreenProps> = {}, customer: unknown = null) => {
  const screen = <CheckoutScreen {...propsOf(cart, more, customer)} />
  await act(async () => { root.render(strict ? <React.StrictMode>{screen}</React.StrictMode> : screen) })
}
const field = (name: string) => host.querySelector(`[name="${name}"]`) as HTMLInputElement & HTMLSelectElement
const enter = (name: string, value: string) =>
  act(() => {
    const el = field(name)
    const select = el.tagName === "SELECT"
    Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true }))
  })
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const button = () => byId("submit-order-button") as HTMLButtonElement
const press = () => act(async () => { button().click() })
const click = (id: string) => act(async () => { byId(id).click() })
const pick = (name: string, value: string) => act(async () => { host.querySelector<HTMLInputElement>(`[name="${name}"][value="${value}"]`)!.click() })
const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms) })
const fill = (prefix = "shipping_address", address: Record<string, string> = home) => {
  for (const [part, value] of Object.entries(address)) if (part !== "country_code") enter(`${prefix}.${part}`, value)
}
const fillAll = async () => {
  enter("email", "ana@example.com")
  fill()
  await click("age-attest-checkbox")
}
const errorOf = (name: string) => document.getElementById(`${name}-error`)?.textContent
const alerts = () => Array.from(host.querySelectorAll('[role="alert"]')).map((one) => one.textContent)
/** The page as it is while the shopper is on another one. */
const goAway = () => act(() => root.render(null))
const ticked = (name: string) => host.querySelector<HTMLInputElement>(`[name="${name}"]:checked`)?.value
/** What a screen reader says by itself: how the press goes or else the total, and a mistake that is not where the focus is. */
const spoken = () => Array.from(host.querySelectorAll('.rf-pay-bar [role="status"]')).map((one) => one.textContent)
const sent = (call = 0) => jest.mocked(submitCheckout).mock.calls[call][0]
const saved = () => jest.mocked(saveCheckout).mock.calls.map(([input]) => input.fields)

describe("one screen", () => {
  it("shows contact, address, delivery, age and payment together, with one button for all of it", async () => {
    await open()
    expect(Array.from(host.querySelectorAll("form#checkout-form h2")).map((title) => title.textContent)).toEqual([
      "01How to reach you", "02Shipping address", "03Delivery options", "04Age check", "05How you’ll pay",
    ])
    // The hidden one is for Enter ("before the script is there").
    const submits = Array.from(host.querySelectorAll<HTMLButtonElement>('button:not([type="button"], [aria-hidden])'))
    expect(submits).toEqual([button()])
    expect(button().form).toBe(host.querySelector("form#checkout-form"))
    expect(button().textContent).toBe("Place order · $72.99")
  })

  it("asks for 21+ with one tick and never for a birth date", async () => {
    await open()
    expect(byId("age-attest-checkbox").closest("label")?.textContent).toBe("I am 21 or older")
    expect(host.innerHTML).not.toMatch(/birth|bday|type="date"/i)
  })

  it("numbers the delivery window among the others while the shop uses it", async () => {
    await open({}, { windows: { enabled: true, selected: null, windows: [], message: null } as never })
    expect(byId("window").textContent).toBe("4 false")
    expect(byId("checkout-form").textContent).toMatch(/05Age check.*06How you’ll pay/)
  })

  // Chrome fills in only the fields that name the same address as the one that was tapped.
  it("lets a browser fill in contact and address together", async () => {
    await open()
    const together = Array.from(host.querySelectorAll('#checkout-contact input, #checkout-address [name^="shipping_address."]'))
    expect(together).toHaveLength(11)
    for (const one of together) expect(one.getAttribute("autocomplete")).toMatch(/^shipping [a-z0-9-]+$/)
  })

  it("has the only country and the first delivery option chosen", async () => {
    await open()
    expect(field("shipping_address.country_code").value).toBe("us")
    expect(host.querySelector<HTMLInputElement>('[name="shipping_option_id"]:checked')?.value).toBe("so_standard")
  })
})

describe("the check before anything is sent", () => {
  it("names every missing answer beside its field, goes to the first one and sends nothing", async () => {
    await open()
    await press()
    expect(submitCheckout).not.toHaveBeenCalled()
    expect(errorOf("email")).toBe("Enter your email.")
    expect(errorOf("shipping_address.first_name")).toBe("Enter your first name.")
    expect(errorOf("shipping_address.province")).toBe("Choose your state.")
    expect(errorOf("attested")).toBe("Confirm that you are 21 or older to continue.")
    expect(document.activeElement).toBe(field("email"))
    // Read out with the field.
    expect(field("email").getAttribute("aria-invalid")).toBe("true")
    expect(field("email").getAttribute("aria-describedby")).toBe("email-error")
    expect(alerts()).toEqual([])
  })

  it("takes a message away as soon as its field changes, and only that one", async () => {
    await open()
    await press()
    enter("email", "a")
    expect(errorOf("email")).toBeUndefined()
    expect(field("email").hasAttribute("aria-invalid")).toBe(false)
    expect(errorOf("shipping_address.first_name")).toBe("Enter your first name.")
  })

  it("refuses an order without the 21+ tick and goes to it", async () => {
    await open()
    enter("email", "ana@example.com")
    fill()
    await press()
    expect(submitCheckout).not.toHaveBeenCalled()
    expect(errorOf("attested")).toBe("Confirm that you are 21 or older to continue.")
    expect(document.activeElement).toBe(byId("age-attest-checkbox"))
  })

  it("says what is wrong with a field when the shopper leaves it, once the tap is over, and nothing about an empty one", async () => {
    await open()
    enter("email", "ana@example")
    act(() => { field("email").focus(); field("shipping_address.first_name").focus(); field("shipping_address.last_name").focus() })
    expect(errorOf("email")).toBeUndefined()
    await wait(200)
    expect(errorOf("email")).toBe("Check your email address for typos.")
    expect(errorOf("shipping_address.first_name")).toBeUndefined()
    // The focus is in another field by now, so the message is read out by itself, until that field changes.
    expect(spoken()[1]).toBe("Check your email address for typos.")
    enter("email", "ana@example.com")
    expect(spoken()[1]).toBe("")
  })

  it("leaves the last word to a press on the button that ended the typing", async () => {
    await open()
    enter("shipping_address.postal_code", "123")
    act(() => { field("shipping_address.postal_code").focus(); field("shipping_address.postal_code").blur() })
    await press()
    // The first mistake has the focus and is read out with its field.
    expect(document.activeElement).toBe(field("email"))
    await wait(1000)
    expect(errorOf("shipping_address.postal_code")).toBe("Enter a 5-digit ZIP code.")
    expect(spoken()[1]).toBe("")
  })

  it("says so when nothing delivers to the address, sends nothing and goes to that part", async () => {
    const text = "We couldn’t find a delivery option. Check your address."
    await open({}, { deliveries: [] })
    expect(byId("no-delivery-methods").textContent).toBe(text)
    expect(spoken()[1]).toBe("")
    await fillAll()
    await press()
    expect(document.activeElement?.id).toBe("checkout-delivery-title")
    expect(spoken()[1]).toBe(text)
    // A second press says it a second time: only text that is new is read out.
    await press()
    expect(spoken()[1]).not.toBe(text)
    expect(spoken()[1]!.trim()).toBe(text)
    expect(submitCheckout).not.toHaveBeenCalled()
  })

  it("says so when there is no way to pay, sends nothing and goes to that part", async () => {
    const text = "You can’t pay right now. Refresh the page to try again."
    await open({}, { payments: [], payWith: "" })
    expect(byId("no-payment-methods").textContent).toBe(text)
    expect(button().textContent).toContain("Payment unavailable")
    expect(button().getAttribute("aria-disabled")).toBe("true")
    await fillAll()
    await press()
    expect(document.activeElement?.id).toBe("checkout-payment-title")
    expect(spoken()[1]).toBe(text)
    expect(submitCheckout).not.toHaveBeenCalled()
  })

  it("asks for a delivery window while the shop uses them, and goes to that part", async () => {
    const windows = (selected: object | null) => ({ windows: { enabled: true, selected, windows: [], message: null } as never })
    await open({}, windows(null))
    await fillAll()
    await press()
    expect(submitCheckout).not.toHaveBeenCalled()
    expect(document.activeElement?.id).toBe("delivery-window-heading")
    expect(spoken()[1]).toBe("Reserve a delivery window first.")
    await open({}, windows({ start: "2026-12-26T18:00:00.000Z" }))
    await press()
    expect(submitCheckout).toHaveBeenCalledTimes(1)
  })

  it("goes to the next field on Enter and never orders with it", async () => {
    await open()
    await fillAll()
    // A browser sends the form on Enter unless the key is taken from it, in a tick and a choice as well. jsdom does not, so that is asked for.
    const enterOn = (name: string) => act(() => {
      const key = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      field(name).focus()
      field(name).dispatchEvent(key)
      expect(key.defaultPrevented).toBe(true)
    })
    enterOn("email")
    expect(document.activeElement).toBe(field("shipping_address.phone"))
    // Hidden fields, like those of the billing address, are passed over.
    enterOn("shipping_address.postal_code")
    expect(document.activeElement).toBe(field("shipping_address.country_code"))
    for (const name of ["attested", "shipping_option_id", "provider_id"]) {
      enterOn(name)
      expect(document.activeElement).toBe(field(name))
    }
    expect(submitCheckout).not.toHaveBeenCalled()
  })
})

describe("Place order", () => {
  it("sends everything with the total on the button, once, however often it is pressed", async () => {
    await open()
    await fillAll()
    await press()
    await press()
    expect(submitCheckout).toHaveBeenCalledTimes(1)
    expect(sent()).toEqual({
      cartId: "cart_1",
      shownTotal: 72.99,
      shownGoods: "",
      fields: expect.objectContaining({
        email: "ana@example.com", "shipping_address.address_2": "Apt 4", "shipping_address.province": "CA", "shipping_address.country_code": "us",
        same_as_billing: "on", shipping_option_id: "so_standard", attested: "on", provider_id: "pp_cashapp_default",
      }),
    })
    expect(button().textContent).toBe("Placing your order…")
    expect(spoken()[0]).toBe("Placing your order…")
    // Not `disabled`, which would throw the keyboard focus away.
    expect(button().getAttribute("aria-disabled")).toBe("true")
  })

  it("agrees to the goods on the page, by size and number", async () => {
    const line = (variant_id: string, quantity: number) => ({ id: `item_${variant_id}`, variant_id, quantity })
    await open({ items: [line("variant_b", 1), line("variant_a", 2)] })
    await fillAll()
    await press()
    expect(sent().shownGoods).toBe("variant_a:2 variant_b:1")
  })

  it("agrees to the delivery window on the page", async () => {
    await open({}, { windows: { enabled: true, selected: { start: "2026-12-30T18:00:00.000Z" }, windows: [], message: null } as never })
    await fillAll()
    await press()
    expect(sent().shownWindow).toBe("2026-12-30T18:00:00.000Z")
  })

  it("says after a while that it takes long, and offers the way out: loading the page again", async () => {
    await open()
    await fillAll()
    await press()
    await wait(14_999)
    expect(byId("checkout-slow")).toBeNull()
    await wait(1)
    expect(byId("checkout-slow").textContent).toMatch(/^Still waiting for an answer\..*Reload page$/)
    expect(spoken()[0]).toMatch(/^Still waiting for an answer\./)
    // The answer can still come.
    await act(async () => answers[0]({ ok: false, outcome: "refused", message: "Please check your cart." }))
    expect(byId("checkout-slow")).toBeNull()
    expect(alerts()).toEqual(["Please check your cart."])
  })

  it("shows a refusal and keeps every entry for the next press", async () => {
    await open()
    await fillAll()
    answerWith({ ok: false, outcome: "refused", message: "Blue Dream is no longer available. Please remove it from your cart." })
    await press()
    expect(alerts()).toEqual(["Blue Dream is no longer available. Please remove it from your cart."])
    expect(byId("order-error-cart-link").getAttribute("href")).toBe("/us/cart")
    expect(field("shipping_address.address_1").value).toBe("12 Oak St")
    expect(field("shipping_address.province").value).toBe("CA")
    await press()
    expect(sent(1)).toEqual(sent(0))
    expect(alerts()).toEqual([])
  })

  it("shows a changed total, and the next press agrees to the new one", async () => {
    await open()
    await fillAll()
    answerWith({ ok: false, outcome: "stopped", message: "Your total changed from $72.99 to $82.99. Check it, then place your order." })
    await press()
    expect(alerts()).toEqual(["Your total changed from $72.99 to $82.99. Check it, then place your order."])
    await open({ total: 82.99, item_total: 70, shipping_total: 12.99, shipping_methods: [{ shipping_option_id: "so_standard" }] })
    expect(button().textContent).toBe("Place order · $82.99")
    await press()
    expect(sent(1).shownTotal).toBe(82.99)
  })

  it("puts an answer about a field beside the field", async () => {
    await open()
    await fillAll()
    answerWith({ ok: false, outcome: "stopped", message: "", errors: { "shipping_address.postal_code": "Enter a 5-digit ZIP code." } })
    await press()
    expect(errorOf("shipping_address.postal_code")).toBe("Enter a 5-digit ZIP code.")
    expect(document.activeElement).toBe(field("shipping_address.postal_code"))
    expect(button().getAttribute("aria-disabled")).toBeNull()
  })

  it.each([
    ["lost on the way", () => jest.mocked(submitCheckout).mockRejectedValue(new TypeError("Failed to fetch"))],
    ["unknown to the server", () => answerWith({ ok: false, outcome: "unknown", message: "anything" })],
  ])("never calls an order failed whose answer is %s", async (_name, lose) => {
    await open()
    await fillAll()
    lose()
    await press()
    expect(alerts()).toHaveLength(1)
    expect(alerts()[0]).toContain(ORDER_UNCONFIRMED)
    expect(host.innerHTML).not.toContain("Failed to fetch")
    // A guest has no list of orders, and the page that finds one asks for a number that only the email says.
    expect(byId("order-unconfirmed-orders-link")).toBeNull()

    // Try again names the same cart. A press that stops before the order says nothing about the earlier one.
    answerWith({ ok: false, outcome: "stopped", message: "We could not save your details. Check your connection and try again." })
    await click("order-unconfirmed-retry")
    expect(sent(1).cartId).toBe("cart_1")
    expect(alerts().join()).toContain(ORDER_UNCONFIRMED)
    expect(alerts().join()).toContain("We could not save your details.")

    // Only the backend's word ends the doubt.
    answerWith({ ok: false, outcome: "refused", message: "Please check your cart." })
    await click("order-unconfirmed-retry")
    expect(alerts()).toEqual(["Please check your cart."])
  })

  it("shows the way to the orders that hold up another Cash App order", async () => {
    await open({}, {}, { id: "cus_ana", email: "ana@example.com", addresses: [] })
    await fillAll()
    answerWith({ ok: false, outcome: "refused", message: "You have unpaid Cash App orders. Please pay or cancel them first." })
    await press()
    expect(byId("cashapp-cap-message").textContent).toContain("Open Cash App orders")
    expect(byId("cashapp-cap-orders-link").getAttribute("href")).toBe("/us/account/orders")
    expect(byId("cashapp-cap-message").textContent).not.toContain("another payment method")
    // Another cart would not help.
    expect(byId("order-error-cart-link")).toBeNull()
  })

  it.each([
    ["a customer", customer, "or choose another payment method above."],
    ["a guest", null, "You can also choose another payment method above."],
  ])("points %s to the other way to pay where the page offers one", async (_who, account, text) => {
    await open({}, { payments: [cashApp, mainStore] }, account)
    await fillAll()
    answerWith({ ok: false, outcome: "refused", message: "You have unpaid Cash App orders. Please pay or cancel them first." })
    await press()
    expect(byId("cashapp-cap-message").textContent).toContain(text)
    expect(byId("cashapp-cap-message").textContent).toContain(
      "Already paid? Don’t pay again. Wait for confirmation. For orders you haven’t paid, follow the instructions in your order email."
    )
    expect(!!byId("cashapp-cap-orders-link")).toBe(!!account)
  })

  it("asks for no payment when the cart is covered in full", async () => {
    await open({ total: 0, item_total: 60, shipping_total: 0, shipping_methods: [{ shipping_option_id: "so_standard" }] })
    expect(byId("payment-not-needed").textContent).toBe("Your order is covered. No payment needed.")
    expect(field("provider_id")).toBeNull()
    expect(button().textContent).toBe("Place order · $0.00")
    await fillAll()
    await press()
    expect(sent().fields.provider_id).toBe("")
  })
})

describe("a sign-in that ran out", () => {
  const signedOut = { ok: false as const, message: "", signIn: true }

  it("is named as soon as a save finds out, and is over when a later save gets through", async () => {
    jest.mocked(saveCheckout).mockImplementationOnce(async (_input, onResult) => { onResult(signedOut); return signedOut })
    jest.mocked(saveCheckout).mockImplementation(async (_input, onResult) => { onResult({ ok: true }); return { ok: true } })
    await open()
    await wait(600)
    expect(alerts()).toEqual([expect.stringMatching(/^You were signed out\.Sign in again to use this cart\./)])
    // The shopper is busy further up. Nothing moves under their hands.
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
    await click("age-attest-checkbox")
    await wait(600)
    expect(alerts()).toEqual([])
  })

  it("stops the press, takes the shopper to the message and from there to the sign-in", async () => {
    await open()
    await fillAll()
    answerWith({ ...signedOut, outcome: "stopped" })
    await press()
    expect(alerts()).toEqual([expect.stringContaining("Sign in again to use this cart.")])
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    expect(button().getAttribute("aria-disabled")).toBeNull()
    await click("checkout-sign-in")
    expect(jest.mocked(signInAgain).mock.calls).toEqual([["/us/checkout"]])
    expect(alerts()[0]).not.toContain("We could not open")
  })

  it("says so when the way to the sign-in fails, and lets the shopper try again", async () => {
    const text = "We could not open the sign-in page. Check your connection and try again."
    await open()
    await fillAll()
    answerWith({ ...signedOut, outcome: "stopped" })
    await press()
    jest.mocked(signInAgain).mockRejectedValueOnce(new TypeError("Failed to fetch"))
    await click("checkout-sign-in")
    expect(alerts()).toEqual([expect.stringContaining(text)])
    expect(host.innerHTML).not.toContain("Failed to fetch")
    await click("checkout-sign-in")
    expect(signInAgain).toHaveBeenCalledTimes(2)
    expect(alerts()[0]).not.toContain(text)

    // The way there comes as an error too. Next's router listens for exactly that one, so it must get out.
    let way: unknown
    let out: unknown
    try { redirect("/us/account") } catch (error) { way = error }
    jest.mocked(signInAgain).mockReturnValueOnce({ catch: (hear: (error: unknown) => void) => { try { hear(way) } catch (error) { out = error } } } as never)
    await click("checkout-sign-in")
    expect(out).toBe(way)
    expect(alerts()[0]).not.toContain(text)
  })
})

describe("Main Store", () => {
  const both = { payments: [mainStore, cashApp] }

  it("may be missing when the backend does not say: the page tells so and asks again on a press", async () => {
    await open({}, { partial: true })
    expect(byId("payment-methods-partial").textContent).toContain("We couldn’t load every payment option.")
    await click("checkout-options-retry")
    expect(refresh).toHaveBeenCalledTimes(1)
    await open({ total: 0, shipping_methods: [{ shipping_option_id: "so_standard" }] }, { partial: true })
    expect(byId("payment-methods-partial")).toBeNull()
  })

  it("is chosen when the page opens, says where the shopper pays, and leaves for that page", async () => {
    await open({}, both)
    expect(host.querySelector<HTMLInputElement>('[name="provider_id"]:checked')?.value).toBe(MAIN_STORE)
    expect(byId("payment-options-container").textContent).toContain("Pay on Main Store. Come back here to check your order.")
    expect(button().textContent).toBe("Continue to payment · $72.99")
    await fillAll()
    // jsdom can follow no other change of the address than this one.
    answerWith({ ok: true, url: `${window.location.href}#pay` })
    await press()
    expect(sent().fields.provider_id).toBe(MAIN_STORE)
    // The answer ends with this page, sent once more.
    expect(window.location.hash).toBe("")
    await open({}, both)
    expect(window.location.hash).toBe("#pay")
    // The page is on its way out.
    expect(button().textContent).toBe("Opening payment…")
  })

  // The backend did not say for one read whether the store is joined. Cash App in its place would be an order that nobody meant.
  it("is not replaced by another method when it is gone: the shopper decides", async () => {
    await open({}, both)
    await fillAll()
    await open({}, { payments: [cashApp], partial: true })
    expect(ticked("provider_id")).toBeUndefined()
    expect(button().textContent).toBe("Place order · $72.99")
    await press()
    expect(submitCheckout).not.toHaveBeenCalled()
    expect(errorOf("provider_id")).toBe("Choose how to pay.")
    expect(document.activeElement).toBe(field("provider_id"))
    // And it is the chosen one again as soon as it is back.
    await open({}, both)
    expect(ticked("provider_id")).toBe(MAIN_STORE)
  })

  it("can be pressed again when the browser brings the page back as it was left", async () => {
    await open({}, both)
    await fillAll()
    answerWith({ ok: true, url: `${window.location.href}#pay` })
    await press()
    await act(async () => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })) })
    expect(button().getAttribute("aria-disabled")).toBeNull()
  })

  it("leaves Cash App one tap away", async () => {
    await open({}, both)
    await pick("provider_id", "pp_cashapp_default")
    expect(byId("payment-options-container").textContent).toContain("Place your order, then check the next page")
    expect(byId("payment-options-container").textContent).not.toContain("Pay on Main Store")
    expect(button().textContent).toBe("Place order · $72.99")
  })

  it.each([
    ["pp_octopay_native", "/us/checkout?step=review&pm=pp_octopay_native"],
    ["pp_crypto_default", "/us/checkout?step=review"],
  ])("pays with %s in a step of this store", async (id, address) => {
    await open({}, { payments: [{ ...mainStore, id }] })
    await fillAll()
    answerWith({ ok: true })
    await press()
    expect(push).toHaveBeenCalledWith(address)
  })
})

describe("what the total says", () => {
  it("follows the delivery option at once", async () => {
    await open()
    await pick("shipping_option_id", "so_express")
    expect(button().textContent).toBe("Place order · $85.00")
    expect(host.querySelector('[role="status"].sr-only')?.textContent).toBe("Total $85.00")
  })

  it("waits for the server when a payment method has a fee or a discount", async () => {
    let done!: () => void
    jest.mocked(setPaymentMethodPricing).mockReturnValueOnce(new Promise((resolve) => { done = () => resolve({ ok: true, data: undefined }) }))
    const held = { total: 72.99, shipping_total: 12.99, shipping_methods: [{ shipping_option_id: "so_standard" }] }
    const methods = { payments: [{ ...cashApp, line: "payment_method_fee" }, { ...cashApp, id: "pp_crypto_default" }] }
    await open(held, methods)
    expect(setPaymentMethodPricing).toHaveBeenCalledWith("cart_1", "pp_cashapp_default")
    expect(button().textContent).toBe("Updating total…")
    await fillAll()
    await press()
    expect(submitCheckout).not.toHaveBeenCalled()

    await act(async () => done())
    const withFee = { ...held, total: 76.64, credit_lines: [{ amount: -3.65, reference: "payment_method_fee" }] }
    await open(withFee, methods)
    expect(button().textContent).toBe("Place order · $76.64")

    // A method without one takes the line away again.
    await pick("provider_id", "pp_crypto_default")
    expect(setPaymentMethodPricing).toHaveBeenLastCalledWith("cart_1", null)
  })

  // Nothing is left to take it from while a code covers the whole order. Once the code is gone the cart does not say how they pay, so the
  // server puts it back only when this page asks.
  it.each([["came while the page was open", true], ["was there when the page opened", false]])("asks for the fee again when a code that covered the whole order is taken away, one that %s", async (_which, later) => {
    const methods = { payments: [{ ...cashApp, line: "payment_method_fee" }] }
    const held = { total: 72.99, shipping_total: 12.99, shipping_methods: [{ shipping_option_id: "so_standard" }] }
    const withFee = { ...held, total: 76.64, credit_lines: [{ amount: -3.65, reference: "payment_method_fee" }] }
    // It was asked for and came.
    if (later) for (const cart of [held, withFee]) await open(cart, methods)
    jest.mocked(setPaymentMethodPricing).mockClear()
    await open({ ...held, total: 0, shipping_total: 0 }, methods)
    expect(setPaymentMethodPricing).not.toHaveBeenCalled()
    let done!: () => void
    jest.mocked(setPaymentMethodPricing).mockReturnValue(new Promise((resolve) => { done = () => resolve({ ok: true, data: undefined }) }))
    await open(held, methods)
    expect(jest.mocked(setPaymentMethodPricing).mock.calls).toEqual([["cart_1", "pp_cashapp_default"]])
    expect(button().textContent).toBe("Updating total…")
    await act(async () => done())
    await open(withFee, methods)
    expect(button().textContent).toBe("Place order · $76.64")
  })

  it("lets the shopper order when that fails: the press prices the cart again and says what changed", async () => {
    jest.mocked(setPaymentMethodPricing).mockRejectedValue(new TypeError("Failed to fetch"))
    await open({}, { payments: [{ ...cashApp, line: "payment_method_fee" }] })
    await fillAll()
    await press()
    expect(submitCheckout).toHaveBeenCalledTimes(1)
  })

  it("lets the shopper order when that gets no answer for ten seconds", async () => {
    jest.mocked(setPaymentMethodPricing).mockReturnValue(new Promise(() => {}))
    await open({}, { payments: [{ ...cashApp, line: "payment_method_fee" }] })
    await fillAll()
    await wait(9_999)
    expect(button().textContent).toBe("Updating total…")
    expect(spoken()[0]).toBe("Updating total…")
    await wait(1)
    await press()
    expect(submitCheckout).toHaveBeenCalledTimes(1)
  })
})

describe("saving in the background", () => {
  it("saves the delivery option when the page opens, and the address once it is complete", async () => {
    await open()
    await wait(600)
    expect(saved()).toEqual([{ shipping_option_id: "so_standard", attested: "" }])
    enter("email", "ana@example.com")
    enter("shipping_address.address_1", "12 Oak St")
    await wait(5000)
    expect(saved()).toHaveLength(1)
    fill()
    await wait(599)
    expect(saved()).toHaveLength(1)
    await wait(1)
    expect(saved()).toHaveLength(2)
    expect(saved()[1]).toMatchObject({ email: "ana@example.com", "shipping_address.city": "Los Angeles", shipping_option_id: "so_standard" })
    // The payment is opened by the press, never before.
    expect(saved()[1]).not.toHaveProperty("provider_id")
  })

  it("saves nothing that the cart holds already", async () => {
    await open({ email: "ana@example.com", shipping_address: home, billing_address: home, shipping_methods: [{ shipping_option_id: "so_standard" }] })
    await wait(5000)
    expect(saveCheckout).not.toHaveBeenCalled()
  })

  it("waits while the shopper is still in a text field", async () => {
    await open({ shipping_methods: [{ shipping_option_id: "so_standard" }] })
    enter("email", "ana@example.com")
    act(() => field("shipping_address.postal_code").focus())
    fill()
    await wait(5000)
    expect(saveCheckout).not.toHaveBeenCalled()
    act(() => field("shipping_address.postal_code").blur())
    await wait(600)
    expect(saveCheckout).toHaveBeenCalledTimes(1)
  })

  it("does not wait for a field beside the form: a free shipping code needs the delivery method on the cart", async () => {
    await open({}, { codes: <input aria-label="Enter promo code" /> })
    act(() => { field("email").focus(); document.querySelector<HTMLInputElement>('[aria-label="Enter promo code"]')!.focus() })
    await wait(600)
    expect(saved()).toEqual([{ shipping_option_id: "so_standard", attested: "" }])
  })

  it("tries again with the next pause when a save got lost, and says nothing about it", async () => {
    jest.mocked(saveCheckout).mockRejectedValueOnce(new TypeError("Failed to fetch"))
    await open()
    await wait(600)
    expect(alerts()).toEqual([])
    // Nothing changes in between.
    act(() => field("email").focus())
    act(() => field("email").blur())
    await wait(600)
    expect(saved()).toHaveLength(2)
    expect(saved()[1]).toEqual(saved()[0])
  })

  it("shows a refusal that belongs to a field", async () => {
    jest.mocked(saveCheckout).mockImplementationOnce(async (_input, onResult) => {
      const answer = { ok: false as const, message: "", errors: { shipping_option_id: "This option does not deliver to your address." } }
      onResult(answer)
      return answer
    })
    await open()
    await wait(600)
    expect(errorOf("shipping_option_id")).toBe("This option does not deliver to your address.")
    // Nothing of it was saved, so the next pause sends the same again.
    act(() => field("email").focus())
    act(() => field("email").blur())
    await wait(600)
    expect(saved()).toHaveLength(2)
    expect(saved()[1]).toEqual(saved()[0])
  })

  it("tells when the delivery method is gone for this address, and does not call the next one wrong", async () => {
    const text = "The previous delivery option isn’t available. We picked another. Check it before you order."
    const night = { ...express, id: "so_night", name: "Night" }
    const about = () => Array.from(host.querySelectorAll('[name="shipping_option_id"]')).map((one) => one.getAttribute("aria-describedby"))
    jest.mocked(saveCheckout).mockImplementationOnce(async (_input, onResult) => {
      const answer = { ok: false as const, message: "", errors: { shipping_option_id: "This option does not deliver to your address." } }
      onResult(answer)
      return answer
    })
    await open()
    expect(about()).toEqual([null, null])
    await wait(600)
    expect(errorOf("shipping_option_id")).toBe("This option does not deliver to your address.")
    // Read out with each of them.
    expect(about()).toEqual(["shipping_option_id-error", "shipping_option_id-error"])
    // There from the start: a region that comes with its text is often not read out.
    expect(byId("delivery-changed").getAttribute("role")).toBe("status")
    expect(byId("delivery-changed").textContent).toBe("")

    await open({}, { deliveries: [express, night] })
    expect(ticked("shipping_option_id")).toBe("so_express")
    expect(errorOf("shipping_option_id")).toBeUndefined()
    expect(byId("delivery-changed").textContent).toBe(text)
    expect(button().textContent).toBe("Place order · $85.00")
    // Another address again, and with it the first method.
    await open()
    expect(ticked("shipping_option_id")).toBe("so_standard")
    expect(byId("delivery-changed").textContent).toBe("")

    await open({}, { deliveries: [express, night] })
    await pick("shipping_option_id", "so_night")
    expect(byId("delivery-changed").textContent).toBe("")
  })

  it("tells it also of a method that the page itself ticked when the address had one", async () => {
    await open({}, { deliveries: [] })
    await open()
    expect(ticked("shipping_option_id")).toBe("so_standard")
    await open({}, { deliveries: [express] })
    expect(ticked("shipping_option_id")).toBe("so_express")
    expect(byId("delivery-changed").textContent).toMatch(/^The previous delivery option isn’t available/)
  })

  // The method was chosen on an earlier visit, or it came with the cart.
  it("tells it also of a method that was gone before the page opened, and goes on telling it after the save", async () => {
    await open({ shipping_methods: [{ shipping_option_id: "so_gone", amount: 5 }], shipping_total: 5, total: 65 })
    expect(ticked("shipping_option_id")).toBe("so_standard")
    expect(byId("delivery-changed").textContent).toMatch(/^The previous delivery option isn’t available/)
    enter("email", "ana@example.com")
    await wait(600)
    expect(saved()).toEqual([expect.objectContaining({ shipping_option_id: "so_standard" })])
    expect(byId("delivery-changed").textContent).toMatch(/^The previous delivery option isn’t available/)
    await pick("shipping_option_id", "so_express")
    expect(byId("delivery-changed").textContent).toBe("")
  })

  it("says nothing about an entry that was changed since it was sent", async () => {
    let answer!: (errors: FieldErrors) => void
    jest.mocked(saveCheckout).mockImplementation((_input, onResult) => new Promise(() => { answer = (errors) => onResult({ ok: false, message: "", errors }) }))
    await open({}, {}, customer)
    await wait(600)
    enter("shipping_address.postal_code", "89102")
    act(() => answer({ "shipping_address.postal_code": "Check your ZIP code.", email: "Check your email." }))
    expect(errorOf("shipping_address.postal_code")).toBeUndefined()
    expect(errorOf("email")).toBe("Check your email.")
    expect(spoken()[1]).toBe("Check your email.")
  })

  it("is not started again by the press itself", async () => {
    await open()
    await fillAll()
    await press()
    await wait(5000)
    expect(saveCheckout).not.toHaveBeenCalled()
  })
})

describe("what the shopper typed", () => {
  it("stays when the cart is read again, for example after a promotion code", async () => {
    await open()
    await fillAll()
    await open({ promotions: [{ code: "FIRE20" }], total: 50, email: "" })
    expect(field("email").value).toBe("ana@example.com")
    expect(field("shipping_address.address_1").value).toBe("12 Oak St")
    expect(field("shipping_address.province").value).toBe("CA")
    expect(field("attested").checked).toBe(true)
    expect(button().textContent).toBe("Place order · $62.99")
  })

  it("goes into the cart of now when another tab put another one in this browser", async () => {
    await open()
    await fillAll()
    await wait(600)
    jest.mocked(saveCheckout).mockClear()
    answerWith({ ok: false, outcome: "stopped", message: "Your cart changed. Check it, then place your order." })
    await press()
    await open({ id: "cart_2", total: 34, item_total: 34 })
    expect(alerts()).toEqual(["Your cart changed. Check it, then place your order."])
    expect(button().textContent).toBe("Place order · $46.99")
    expect(field("shipping_address.address_1").value).toBe("12 Oak St")
    expect(field("attested").checked).toBe(true)
    await wait(600)
    expect(jest.mocked(saveCheckout).mock.calls.map(([input]) => [input.cartId, input.fields.email, input.fields.attested])).toEqual([["cart_2", "ana@example.com", "on"]])
    await press()
    expect(sent(1)).toMatchObject({ cartId: "cart_2", shownTotal: 46.99 })
  })

  it("a billing address survives the tick going on and off, and is sent only without it", async () => {
    await open()
    await fillAll()
    expect(field("billing_address.city").closest("fieldset")!.hidden).toBe(true)
    await click("billing-address-checkbox")
    expect(field("billing_address.city").closest("fieldset")!.hidden).toBe(false)
    fill("billing_address", { ...home, province: "TX" })
    await click("billing-address-checkbox")
    await click("billing-address-checkbox")
    expect(field("billing_address.province").value).toBe("TX")
    await press()
    expect(sent().fields).toMatchObject({ "shipping_address.province": "CA", "billing_address.province": "TX", "billing_address.address_2": "Apt 4", same_as_billing: "" })
  })

  it("is asked for when the billing address is another one", async () => {
    await open()
    await fillAll()
    await click("billing-address-checkbox")
    await press()
    expect(submitCheckout).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field("billing_address.first_name"))
  })

  it("starts with the email of the account, or the cart's own when it has one", async () => {
    const customer = { id: "cus_ana", email: "ana@example.com", addresses: [] }
    await open({}, {}, customer)
    expect(field("email").value).toBe("ana@example.com")
    act(() => root.render(null))
    await open({ email: "other@example.com" }, {}, customer)
    expect(field("email").value).toBe("other@example.com")
  })
})

// "Edit your cart", Back and the browser's own button all take the page away, and most of the form is saved only when it is complete.
describe("what was entered before the shopper went to another page", () => {
  const both = { payments: [mainStore, cashApp] }

  it("is there again on the way back, with every choice, and is saved then", async () => {
    await open({}, both)
    await fillAll()
    enter("shipping_address.phone", "3105550100")
    await click("billing-address-checkbox")
    fill("billing_address", { ...home, province: "TX" })
    await pick("shipping_option_id", "so_express")
    await pick("provider_id", "pp_cashapp_default")
    goAway()
    expect(saveCheckout).not.toHaveBeenCalled()

    await open({}, both)
    expect(button().textContent).toBe("Place order · $85.00")
    expect(ticked("provider_id")).toBe("pp_cashapp_default")
    expect(field("billing_address.city").closest("fieldset")!.hidden).toBe(false)
    const all = {
      email: "ana@example.com", "shipping_address.phone": "3105550100", "shipping_address.address_1": "12 Oak St", "shipping_address.province": "CA",
      "billing_address.province": "TX", same_as_billing: "", shipping_option_id: "so_express", attested: "on",
    }
    await wait(600)
    expect(saved()).toEqual([expect.objectContaining(all)])
    await press()
    expect(sent().fields).toMatchObject({ ...all, provider_id: "pp_cashapp_default" })
  })

  it("is there again when it was only begun", async () => {
    await open()
    enter("email", "ana@")
    enter("shipping_address.first_name", "Ana")
    goAway()
    await open()
    expect([field("email").value, field("shipping_address.first_name").value]).toEqual(["ana@", "Ana"])
    expect(field("shipping_address.country_code").value).toBe("us")
  })

  it("belongs to that cart, and to no later one", async () => {
    await open()
    await fillAll()
    goAway()
    await open({ id: "cart_2" })
    expect([field("email").value, field("shipping_address.address_1").value, field("attested").checked]).toEqual(["", "", false])
  })

  it("is all that comes back: the page knows better about what was left alone", async () => {
    // A guest who gave an email, looked at the form and signed in.
    await open()
    enter("email", "other@example.com")
    goAway()
    await open({}, {}, customer)
    expect(field("email").value).toBe("other@example.com")
    expect(field("shipping_address.city").value).toBe("Las Vegas")
    expect(field("saved_address").value).toBe("addr_work")
    // A customer who corrected the address in the account.
    goAway()
    await open({}, {}, { ...customer, addresses: [{ ...customer.addresses[1], city: "Reno" }] })
    expect(field("shipping_address.city").value).toBe("Reno")
  })

  it("keeps an address whole, with what was taken out of it", async () => {
    await open({}, {}, customer)
    enter("saved_address", "addr_home")
    enter("shipping_address.address_2", "")
    goAway()
    await open({}, {}, customer)
    expect(field("shipping_address.address_1").value).toBe("12 Oak St")
    expect(field("shipping_address.address_2").value).toBe("")
    expect(field("shipping_address.city").value).toBe("Los Angeles")
    expect(field("saved_address").value).toBe("")
  })

  it("mixes no address with the one that the page has by now, and the phone number is no part of one", async () => {
    await open({}, {}, customer)
    enter("shipping_address.address_1", "2 Main St")
    goAway()
    // The other address is the default of the account by now.
    const moved = { ...customer, addresses: [customer.addresses[0]] }
    await open({}, {}, moved)
    expect(["address_1", "address_2", "city", "province", "postal_code"].map((part) => field(`shipping_address.${part}`).value)).toEqual(["2 Main St", "", "Las Vegas", "NV", "89101"])
    goAway()

    await open({ id: "cart_2" }, {}, customer)
    enter("shipping_address.phone", "4155550123")
    goAway()
    await open({ id: "cart_2" }, {}, moved)
    expect(field("shipping_address.phone").value).toBe("4155550123")
    expect(field("shipping_address.city").value).toBe("Los Angeles")
  })

  it("knows a saved address again, and tells its phone number from one that was typed", async () => {
    const athome = { ...customer, addresses: customer.addresses.map((one) => ({ ...one, is_default_shipping: one.id === "addr_home" })) }
    await open({}, {}, athome)
    enter("saved_address", "addr_work")
    goAway()
    await open({}, {}, athome)
    expect(field("saved_address").value).toBe("addr_work")
    expect(field("shipping_address.city").value).toBe("Las Vegas")
    expect(field("shipping_address.phone").value).toBe("3105550100")
    enter("saved_address", "addr_home")
    expect(field("shipping_address.phone").value).toBe("")
    enter("shipping_address.phone", "4155550123")
    enter("saved_address", "addr_work")
    goAway()
    await open({}, {}, athome)
    enter("saved_address", "addr_home")
    expect(field("shipping_address.phone").value).toBe("4155550123")
  })

  it("stays when the cart holds it by now and it happens to be a saved address", async () => {
    await open({}, {}, customer)
    enter("saved_address", "addr_home")
    enter("shipping_address.address_1", "12 Oak")
    enter("shipping_address.address_1", "12 Oak St")
    expect(field("saved_address").value).toBe("")
    goAway()
    await open({ email: "ana@example.com", shipping_address: home, billing_address: home }, {}, customer)
    expect(field("shipping_address.address_1").value).toBe("12 Oak St")
    expect(field("saved_address").value).toBe("addr_home")
  })

  it("says so when the delivery method is no longer offered: another one costs something else", async () => {
    const without = { deliveries: [standard, { ...express, amount: null, available: false }] }
    await open()
    await fillAll()
    await pick("shipping_option_id", "so_express")
    goAway()
    await open({}, without)
    expect(byId("delivery-changed").textContent).toMatch(/^The previous delivery option isn’t available/)
    expect(button().textContent).toBe("Place order · $72.99")
    await wait(600)
    expect(byId("delivery-changed").textContent).toMatch(/^The previous delivery option isn’t available/)
    await press()
    expect(sent().fields.shipping_option_id).toBe("so_standard")
  })

  it("says it also when the cart holds the method that is ticked now", async () => {
    const held = { shipping_methods: [{ shipping_option_id: "so_standard", amount: 12.99 }], shipping_total: 12.99, total: 72.99 }
    await open(held)
    await pick("shipping_option_id", "so_express")
    goAway()
    await open(held, { deliveries: [standard] })
    expect(ticked("shipping_option_id")).toBe("so_standard")
    expect(byId("delivery-changed").textContent).toMatch(/^The previous delivery option isn’t available/)
  })

  // The order is covered on both visits and the cart holds that method, so nothing makes the page draw once more and put it right.
  it("ticks no delivery method that is shown and cannot be had", async () => {
    const free = [{ ...standard, amount: 0 }, { ...express, amount: 0 }]
    await open({ total: 0 }, { deliveries: free })
    await pick("shipping_option_id", "so_express")
    goAway()
    await open({ total: 0, shipping_methods: [{ shipping_option_id: "so_express", amount: 0 }] }, { deliveries: [free[0], { ...free[1], available: false }] })
    expect(ticked("shipping_option_id")).toBe("so_standard")
    expect(byId("delivery-changed").textContent).toMatch(/^The previous delivery option isn’t available/)
  })

  // Also when nobody had touched the choice: the shopper saw Main Store ticked, and an order by Cash App is something else.
  it.each([["was chosen", true], ["was ticked by the page", false]])("ticks no other way to pay when the one that %s is no longer offered", async (_who, chosen) => {
    await open({}, { payments: chosen ? [cashApp, mainStore] : [mainStore, cashApp] })
    await fillAll()
    if (chosen) await pick("provider_id", MAIN_STORE)
    goAway()
    await open({}, { payments: [cashApp] })
    expect(ticked("provider_id")).toBeUndefined()
    await press()
    expect(submitCheckout).not.toHaveBeenCalled()
    expect(errorOf("provider_id")).toBe("Choose how to pay.")
    await pick("provider_id", "pp_cashapp_default")
    await press()
    expect(sent().fields.provider_id).toBe("pp_cashapp_default")
  })

  // The cart has an open payment with it, from a press on an earlier day for example. Medusa drops that payment when the total changes.
  it.each([["on this page", false], ["on another page", true]])("ticks no other way to pay when the one of the open payment is gone and the total changes %s", async (_where, leaving) => {
    await open({}, { payments: [cashApp], payWith: "pp_crypto_default" })
    expect(ticked("provider_id")).toBeUndefined()
    if (leaving) goAway()
    await open({ total: 80 }, { payments: [cashApp] })
    expect(ticked("provider_id")).toBeUndefined()
  })

  it("leaves the main way to pay ticked when it is there now and was not before", async () => {
    await open()
    await fillAll()
    expect(ticked("provider_id")).toBe("pp_cashapp_default")
    goAway()
    await open({}, both)
    expect(ticked("provider_id")).toBe(MAIN_STORE)
  })

  // The cart had none, so the page ticked one and saved it. Then the shopper picked another one in another tab.
  it("is not the delivery method that the page ticked by itself", async () => {
    await open({ shipping_address: home })
    expect(ticked("shipping_option_id")).toBe("so_standard")
    enter("email", "ana@example.com")
    await wait(600)
    expect(saved().at(-1)).toMatchObject({ shipping_option_id: "so_standard" })
    goAway()
    await open({ email: "ana@example.com", shipping_address: home, shipping_methods: [{ shipping_option_id: "so_express", amount: 25 }] })
    expect(ticked("shipping_option_id")).toBe("so_express")
  })

  // The same, but the cart held one that is not offered any more. The page said so and ticked the first one.
  it("is not the delivery method that the page ticked in place of one that is gone", async () => {
    const held = { email: "ana@example.com", shipping_address: home }
    await open({ ...held, shipping_methods: [{ shipping_option_id: "so_old", amount: 9 }] })
    expect(byId("delivery-changed")!.textContent).toBe("The previous delivery option isn’t available. We picked another. Check it before you order.")
    await wait(600)
    expect(saved().at(-1)).toMatchObject({ shipping_option_id: "so_standard" })
    goAway()
    await open({ ...held, shipping_methods: [{ shipping_option_id: "so_express", amount: 25 }] })
    expect(ticked("shipping_option_id")).toBe("so_express")
  })

  const holding = (id: string, amount: number) => ({ email: "ana@example.com", shipping_address: home, billing_address: home, shipping_methods: [{ shipping_option_id: id, amount }] })

  // An address took Express away and the next one brought it back, and all of that was saved. Then the shopper picked the other one in another tab.
  it("is not a delivery method that came back with its address once the cart holds it again", async () => {
    await open(holding("so_express", 25))
    await open(holding("so_express", 25), { deliveries: [standard] })
    await wait(600)
    await open(holding("so_standard", 12.99))
    await wait(600)
    expect(saved().slice(-2)).toMatchObject([{ shipping_option_id: "so_standard" }, { shipping_option_id: "so_express" }])
    await open(holding("so_express", 25))
    // The page is read once more before they leave it.
    await open(holding("so_standard", 12.99))
    goAway()
    await open(holding("so_standard", 12.99))
    expect(ticked("shipping_option_id")).toBe("so_standard")
  })

  // The cart before had none, so the page ticked the first one. Then another tab put a cart in this browser for which Express was picked.
  it.each([["they left before it was saved", false], ["it could not be saved", true]])("is not the delivery method that the page had ticked for the cart before, when %s", async (_which, failing) => {
    await open()
    await wait(600)
    if (failing) jest.mocked(saveCheckout).mockRejectedValue(new TypeError("Failed to fetch"))
    await open({ ...holding("so_express", 25), id: "cart_2" })
    if (failing) await wait(600)
    expect(jest.mocked(saveCheckout).mock.calls.map(([input]) => input.cartId)).toEqual(failing ? ["cart_1", "cart_2"] : ["cart_1"])
    goAway()
    await open({ ...holding("so_express", 25), id: "cart_2" })
    expect(ticked("shipping_option_id")).toBe("so_express")
  })

  // It was saved, and the page was open once more in between. Then the shopper picked another one in another tab.
  it("is not a delivery method that the cart held on the visit after it was picked", async () => {
    await open(holding("so_standard", 12.99))
    await pick("shipping_option_id", "so_express")
    await wait(600)
    goAway()
    await open(holding("so_express", 25))
    expect(ticked("shipping_option_id")).toBe("so_express")
    goAway()
    await open(holding("so_standard", 12.99))
    expect(ticked("shipping_option_id")).toBe("so_standard")
  })

  // The save never reached the cart, and the page was open once more in between.
  it("is also the delivery method that was picked before the visit before", async () => {
    const held = { email: "ana@example.com", shipping_address: home, shipping_methods: [{ shipping_option_id: "so_standard", amount: 12.99 }] }
    await open(held)
    await pick("shipping_option_id", "so_express")
    for (let visit = 0; visit < 2; visit++) {
      goAway()
      await open(held)
      expect(ticked("shipping_option_id")).toBe("so_express")
    }
  })

  it("is the way to pay that was picked last, also when the page had ticked it by itself", async () => {
    await open({}, { ...both, payWith: "pp_cashapp_default" })
    await pick("provider_id", MAIN_STORE)
    goAway()
    await open({}, { ...both, payWith: "pp_cashapp_default" })
    expect(ticked("provider_id")).toBe(MAIN_STORE)
    await pick("provider_id", "pp_cashapp_default")
    goAway()
    // The open payment is gone with a new total, so the page would tick the first method.
    await open({}, both)
    expect(ticked("provider_id")).toBe("pp_cashapp_default")
  })

  it("is also the way to pay that was not offered for a while", async () => {
    const without = { payments: [cashApp], partial: true, payWith: "pp_cashapp_default" }
    await open({}, { ...both, payWith: "pp_cashapp_default" })
    await pick("provider_id", MAIN_STORE)
    // Nothing is ticked in its place, on the second visit either.
    for (let visit = 0; visit < 2; visit++) {
      goAway()
      await open({}, without)
      expect(ticked("provider_id")).toBeUndefined()
    }
    goAway()
    await open({}, { ...both, payWith: "pp_cashapp_default" })
    expect(ticked("provider_id")).toBe(MAIN_STORE)

    // Another one that they pick meanwhile takes its place.
    goAway()
    await open({}, without)
    await pick("provider_id", "pp_cashapp_default")
    goAway()
    await open({}, both)
    expect(ticked("provider_id")).toBe("pp_cashapp_default")
  })

  // The shopper saw it ticked, so another one in its place would be an order that they did not want.
  it.each([["that was picked", true], ["that the page ticked", false]])("is told by an empty choice when the way to pay %s went missing before they left", async (_which, chosen) => {
    const without = { payments: [cashApp], partial: true }
    await open({}, both)
    if (chosen) {
      await pick("provider_id", "pp_cashapp_default")
      await pick("provider_id", MAIN_STORE)
    }
    await open({}, without)
    expect(ticked("provider_id")).toBeUndefined()
    goAway()
    await open({}, without)
    expect(ticked("provider_id")).toBeUndefined()
    goAway()
    // Only what they picked goes before the method of an open payment.
    await open({}, { ...both, payWith: "pp_cashapp_default" })
    expect(ticked("provider_id")).toBe(chosen ? MAIN_STORE : "pp_cashapp_default")
  })

  // The page ticks the same method by itself there, because its payment is open.
  it.each([
    ["another account", {}, { ...customer, id: "cus_ben" }],
    ["another cart", { id: "cart_2" }, customer],
  ])("is not the way to pay for %s", async (_whose, cart, who) => {
    await open({}, both, customer)
    await pick("provider_id", "pp_cashapp_default")
    goAway()
    await open(cart, { ...both, payWith: "pp_cashapp_default" }, who)
    goAway()
    await open(cart, both, who)
    expect(ticked("provider_id")).toBe(MAIN_STORE)
  })

  // What the page opened with was changed and saved. Then the shopper took the change back, and left before that was saved.
  it("is also what was put back to what stood there first", async () => {
    const held = { email: "ana@example.com", shipping_address: home, billing_address: work, shipping_methods: [{ shipping_option_id: "so_standard", amount: 12.99 }] }
    await open(held)
    enter("email", "wrong@example.com")
    enter("shipping_address.address_1", "1 Wrong St")
    await pick("shipping_option_id", "so_express")
    await click("billing-address-checkbox")
    await wait(600)
    expect(saved().at(-1)).toMatchObject({ email: "wrong@example.com", same_as_billing: "on" })
    enter("email", "ana@example.com")
    enter("shipping_address.address_1", "12 Oak St")
    await pick("shipping_option_id", "so_standard")
    await click("billing-address-checkbox")
    goAway()
    const wrong = { ...home, address_1: "1 Wrong St" }
    await open({ email: "wrong@example.com", shipping_address: wrong, billing_address: wrong, shipping_methods: [{ shipping_option_id: "so_express", amount: 25 }] })
    expect([field("email").value, field("shipping_address.address_1").value, ticked("shipping_option_id")]).toEqual(["ana@example.com", "12 Oak St", "so_standard"])
    expect(field("same_as_billing").checked).toBe(false)
    await wait(600)
    expect(saved().at(-1)).toMatchObject({ email: "ana@example.com", "shipping_address.address_1": "12 Oak St", shipping_option_id: "so_standard", same_as_billing: "" })
  })

  // The cart holds the wrong email then, and an order would go there.
  it.each([
    ["its own save is not answered yet", "ana", () => new Promise(() => undefined)],
    ["its own save failed", "ana", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["nobody knows how the save before went", "wrong", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("is that also when %s", async (_when, failing, answer) => {
    const held = { shipping_address: home, billing_address: home, shipping_methods: [{ shipping_option_id: "so_standard", amount: 12.99 }] }
    jest.mocked(saveCheckout).mockImplementation((async ({ fields }: { fields: Record<string, string> }) => (fields.email.startsWith(failing) ? answer() : { ok: true })) as never)
    await open({ ...held, email: "ana@example.com" })
    enter("email", "wrong@example.com")
    await wait(600)
    enter("email", "ana@example.com")
    if (failing === "ana") await wait(600)
    expect(saved().map(({ email }) => email)).toEqual(["wrong@example.com", "ana@example.com"].slice(0, failing === "ana" ? 2 : 1))
    goAway()
    await open({ ...held, email: "wrong@example.com" })
    expect(field("email").value).toBe("ana@example.com")
  })

  // The press was faster than the save in the background.
  it("is that also when only a press had sent the wrong one", async () => {
    await open(holding("so_standard", 12.99))
    await click("age-attest-checkbox")
    enter("email", "wrong@example.com")
    answerWith({ ok: false, outcome: "refused", message: "You have unpaid Cash App orders. Please pay or cancel them first." })
    await press()
    expect(sent().fields.email).toBe("wrong@example.com")
    expect(saveCheckout).not.toHaveBeenCalled()
    enter("email", "ana@example.com")
    goAway()
    await open({ ...holding("so_standard", 12.99), email: "wrong@example.com" })
    expect(field("email").value).toBe("ana@example.com")
  })

  // A press that was refused leaves its payment open, and the page opens with the method of that one.
  it("is also the way to pay that the shopper went back to after a press with another one", async () => {
    await open({}, both)
    await fillAll()
    await pick("provider_id", "pp_cashapp_default")
    answerWith({ ok: false, outcome: "refused", message: "You have unpaid Cash App orders. Please pay or cancel them first." })
    await press()
    await pick("provider_id", MAIN_STORE)
    // Also when they go away and come back twice.
    for (let visit = 0; visit < 2; visit++) {
      goAway()
      await open({}, { ...both, payWith: "pp_cashapp_default" })
      expect(ticked("provider_id")).toBe(MAIN_STORE)
      expect(button().textContent).toBe("Continue to payment · $72.99")
    }
  })

  // On the second visit the payment of a refused press is still open, so the page ticks that method by itself. On the third it is gone:
  // Medusa drops it when the total changes.
  it("is also the way to pay that was picked before the visit before", async () => {
    await open({}, both)
    await pick("provider_id", "pp_cashapp_default")
    for (const payWith of ["pp_cashapp_default", MAIN_STORE]) {
      goAway()
      await open({}, { ...both, payWith })
      expect(ticked("provider_id")).toBe("pp_cashapp_default")
    }
    // Until they pick another one.
    await pick("provider_id", MAIN_STORE)
    goAway()
    await open({}, both)
    expect(ticked("provider_id")).toBe(MAIN_STORE)
  })

  // The page ticks it by itself on the second visit, and another tab puts another cart in this browser then.
  it("is also the way to pay of an earlier visit when the cart is another one by now", async () => {
    await open({}, both)
    await pick("provider_id", "pp_cashapp_default")
    goAway()
    await open({}, { ...both, payWith: "pp_cashapp_default" })
    for (let visit = 0; visit < 2; visit++) {
      await open({ id: "cart_2" }, both)
      expect(ticked("provider_id")).toBe("pp_cashapp_default")
      goAway()
    }
  })

  describe("is also the way to pay while a code covers the whole order: there is no method to tick then", () => {
    const covered = { total: 0, shipping_methods: [{ shipping_option_id: "so_standard" }] }
    const nothingToPay = () => expect([field("provider_id"), byId("payment-not-needed").textContent]).toEqual([null, "Your order is covered. No payment needed."])

    it("picked before it, over several visits", async () => {
      await open({}, both)
      await pick("provider_id", "pp_cashapp_default")
      goAway()
      for (let visit = 0; visit < 2; visit++) {
        await open(covered, both)
        nothingToPay()
        goAway()
      }
      await open({}, both)
      expect(ticked("provider_id")).toBe("pp_cashapp_default")
    })

    // The code goes to the cart on this very page, so the list disappears under the shopper's eyes.
    it.each(["pp_cashapp_default", MAIN_STORE])("picked on the same visit: %s, and not the one of the visit before", async (last) => {
      await open({}, both)
      await pick("provider_id", last === MAIN_STORE ? "pp_cashapp_default" : MAIN_STORE)
      goAway()
      await open({}, both)
      await pick("provider_id", last)
      await open(covered, both)
      nothingToPay()
      goAway()
      await open({}, both)
      expect(ticked("provider_id")).toBe(last)
    })

    it("and it is ticked when the code is taken away on this page", async () => {
      await open({}, both)
      await pick("provider_id", "pp_cashapp_default")
      goAway()
      await open(covered, both)
      nothingToPay()
      await open({}, both)
      expect(ticked("provider_id")).toBe("pp_cashapp_default")
    })

    it("and nothing takes its place when it is no longer offered", async () => {
      await open({}, both)
      await pick("provider_id", "pp_cashapp_default")
      await open(covered, both)
      goAway()
      await open({}, { payments: both.payments.filter(({ id }) => id !== "pp_cashapp_default") })
      expect(ticked("provider_id")).toBeUndefined()
    })

    it("and one that was never shown is not missed", async () => {
      await open(covered, both)
      nothingToPay()
      goAway()
      await open({}, { payments: [cashApp] })
      expect(ticked("provider_id")).toBe("pp_cashapp_default")
    })

    it("but the tick of the page itself is no pick", async () => {
      await open({}, both)
      await open(covered, both)
      goAway()
      await open({}, { ...both, payWith: "pp_cashapp_default" })
      expect(ticked("provider_id")).toBe("pp_cashapp_default")
    })
  })

  it("is not the empty billing address that goes to the cart with the tick", async () => {
    await open()
    await fillAll()
    await wait(600)
    expect(saved().at(-1)).toMatchObject({ same_as_billing: "on", "billing_address.country_code": "" })
    goAway()
    // The cart was given one by another tab.
    await open({ email: "ana@example.com", shipping_address: home, billing_address: work })
    expect([field("same_as_billing").checked, field("billing_address.city").value]).toEqual([false, "Las Vegas"])
  })

  it("is also what stood in the form when another tab put another cart in this browser", async () => {
    const held = { shipping_address: home, billing_address: home }
    await open({ ...held, email: "ana@example.com" })
    await open({ ...held, id: "cart_2", email: "other@example.com" })
    expect(field("email").value).toBe("ana@example.com")
    goAway()
    await open({ ...held, id: "cart_2", email: "other@example.com" })
    expect(field("email").value).toBe("ana@example.com")
  })

  it("never comes back for another account, not even after a sign-in that ran out", async () => {
    const ben = { id: "cus_ben", email: "ben@example.com", addresses: [] }
    await open({}, {}, customer)
    enter("shipping_address.address_1", "2 Secret St")
    goAway()
    // Signed out in between: still the same person, as far as anybody can tell.
    await open()
    expect(field("shipping_address.address_1").value).toBe("2 Secret St")
    goAway()
    await open({}, {}, ben)
    expect([field("shipping_address.address_1").value, field("email").value]).toEqual(["", "ben@example.com"])
    goAway()

    // The sign-in runs out while the page is open.
    await open({ id: "cart_2" }, {}, customer)
    enter("shipping_address.address_1", "2 Secret St")
    await open({ id: "cart_2" })
    goAway()
    await open({ id: "cart_2" }, {}, ben)
    expect([field("shipping_address.address_1").value, field("email").value]).toEqual(["", "ben@example.com"])
  })
})

// `reactStrictMode`: there React takes a page away as it opens and puts it back, before it draws what was set meanwhile.
describe("what was entered, with the development server", () => {
  const both = { payments: [mainStore, cashApp] }
  beforeEach(() => { strict = true })
  afterEach(() => { strict = false })

  it("is there again on every later visit", async () => {
    await open({}, both)
    enter("email", "ana@example.com")
    await pick("shipping_option_id", "so_express")
    await pick("provider_id", "pp_cashapp_default")
    for (let visit = 0; visit < 2; visit++) {
      goAway()
      await open({}, both)
      expect([field("email").value, ticked("shipping_option_id"), ticked("provider_id")]).toEqual(["ana@example.com", "so_express", "pp_cashapp_default"])
    }
  })

  it.each([
    ["it is not offered for a while", MAIN_STORE, {}, { payments: [cashApp], partial: true }],
    ["a code covers the whole order for a while", "pp_cashapp_default", { total: 0, shipping_methods: [{ shipping_option_id: "so_standard" }] }, both],
  ])("is also the way to pay when %s", async (_when, picked, cart, more) => {
    // The page itself ticks the other one.
    const page = { ...both, payWith: picked === MAIN_STORE ? "pp_cashapp_default" : MAIN_STORE }
    await open({}, page)
    await pick("provider_id", picked)
    goAway()
    await open(cart, more)
    expect(ticked("provider_id")).toBeUndefined()
    goAway()
    await open({}, page)
    expect(ticked("provider_id")).toBe(picked)
  })

  // The one of the open payment counts from the start then, though nothing is ticked for it.
  it("goes before the way to pay of an open payment that is gone", async () => {
    await open({}, { ...both, payWith: MAIN_STORE })
    await pick("provider_id", "pp_cashapp_default")
    goAway()
    await open({}, { payments: [cashApp], payWith: MAIN_STORE })
    expect(ticked("provider_id")).toBe("pp_cashapp_default")
  })
})

describe("somebody else who uses this browser while the page is open, in another tab for example", () => {
  const ben = { id: "cus_ben", email: "ben@example.com", addresses: [] }

  const empty = (email: string) => expect([field("shipping_address.address_1").value, field("email").value, field("attested").checked]).toEqual(["", email, false])
  const ofAna = async (cart = {}, account: unknown = customer) => {
    await open(cart, {}, account)
    enter("shipping_address.address_1", "2 Secret St")
    await click("age-attest-checkbox")
  }

  it.each([
    ["another account", {}, ben, "ben@example.com"],
    ["another account with a cart of its own", { id: "cart_2" }, ben, "ben@example.com"],
    // Signing out takes the cart along, so this is a new one.
    ["a guest who began after the customer had signed out", { id: "cart_2" }, null, ""],
  ])("gets a form of its own as %s: nothing of the other one is saved for it, and the page says why it looks different", async (_who, cart, account, email) => {
    await ofAna()
    expect(byId("checkout-anew")).toBeNull()
    await open(cart, {}, account)
    empty(email)
    expect(alerts()).toEqual([expect.stringMatching(/^The account changed, so checkout started over\./)])
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    await wait(600)
    expect(JSON.stringify(saved())).not.toMatch(/Secret|"attested":"on"/)
    // It is known by the next press.
    enter("email", email || "new@example.com")
    fill()
    await click("age-attest-checkbox")
    await press()
    expect(alerts()).toEqual([])
  })

  it("is not taken for the guest who signs in when the sign-in before had run out on an earlier visit", async () => {
    await ofAna()
    goAway()
    await open()
    expect(field("shipping_address.address_1").value).toBe("2 Secret St")
    await open({}, {}, ben)
    empty("ben@example.com")
  })

  it("is long gone when a guest with a cart of their own signs in", async () => {
    await ofAna()
    goAway()
    await open({ id: "cart_2" })
    empty("")
    enter("shipping_address.address_1", "2 Main St")
    await open({ id: "cart_2" }, {}, ben)
    expect(field("shipping_address.address_1").value).toBe("2 Main St")
    expect(alerts()).toEqual([])
  })

  // The new form belongs to the guest from its start, not to the customer before.
  it("is gone for a guest who typed into the new form and signs in then", async () => {
    await ofAna()
    await open({ id: "cart_2" })
    empty("")
    enter("shipping_address.address_1", "2 Main St")
    await open({ id: "cart_2" }, {}, ben)
    expect(field("shipping_address.address_1").value).toBe("2 Main St")
  })

  it("is a guest with another cart who signs in, too: nobody can tell whether it is the same one", async () => {
    await ofAna({}, null)
    await open({ id: "cart_2" }, {}, ben)
    empty("ben@example.com")
  })

  // The form itself stays, with the focus and all.
  it("is not the shopper who signs in, whose sign-in ran out, or who has another cart by now", async () => {
    await open()
    const form = byId("checkout-form")
    enter("shipping_address.address_1", "2 Main St")
    for (const [cart, account] of [[{}, customer], [{}, null], [{}, customer], [{ id: "cart_2" }, customer]] as const) {
      await open(cart, {}, account)
      expect(byId("checkout-form")).toBe(form)
      expect(field("shipping_address.address_1").value).toBe("2 Main St")
      expect(alerts()).toEqual([])
    }
  })
})

describe("the bar with the button", () => {
  it("makes room while the shopper types, until the tap that ended it is over", async () => {
    await open()
    const away = () => host.querySelector(".rf-pay-bar")!.hasAttribute("data-away")
    expect(away()).toBe(false)
    act(() => field("email").focus())
    expect(away()).toBe(true)
    act(() => field("shipping_address.city").focus())
    await wait(1000)
    expect(away()).toBe(true)
    // Were it back at once, it would lie under the finger that is on something else.
    act(() => field("shipping_address.city").blur())
    await wait(299)
    expect(away()).toBe(true)
    await wait(1)
    expect(away()).toBe(false)
    act(() => field("attested").focus())
    expect(away()).toBe(false)
  })

  // Whatever moves under a slow tap takes it away from what it was on.
  it("waits for the end of a tap that takes long, and so does a message", async () => {
    const pointer = (type: string) => act(() => { window.dispatchEvent(Object.assign(new Event(type), { button: 0 })) })
    const away = () => host.querySelector(".rf-pay-bar")!.hasAttribute("data-away")
    const leaveField = (email: string) => { act(() => field("email").focus()); enter("email", email); pointer("pointerdown"); act(() => field("email").blur()) }
    await open()
    leaveField("ana@example")
    await wait(1000)
    expect([errorOf("email"), away()]).toEqual([undefined, true])
    pointer("pointerup")
    await wait(100)
    expect([errorOf("email"), away()]).toEqual(["Check your email address for typos.", false])
    // A browser that keeps the end of a tap to itself does not keep the button away for good.
    leaveField("ana@other")
    await wait(2900)
    expect([errorOf("email"), away()]).toEqual([undefined, true])
    await wait(200)
    expect([errorOf("email"), away()]).toEqual(["Check your email address for typos.", false])
  })

  const css = fs.readFileSync(path.resolve(__dirname, "../../../../../styles/original/bag-checkout.css"), "utf8")
  it("goes back to its place in the page while it is away", () => {
    expect(css).toMatch(/\.rf-pay-bar \{\s+@apply sticky /)
    expect(css).toMatch(/\.rf-pay-bar\[data-away\] \{\s+position: static;/)
  })

  // No test here can scroll. The one browser that needs it is WebKit (see the comment beside the rule), and only these pages do.
  it("stays under the finger in Safari: nothing there corrects the scroll position while the page goes to a mistake", () => {
    expect(css.match(/overflow-anchor/g)).toHaveLength(1)
    expect(css).toMatch(/@supports \(font: -apple-system-body\) \{\s+html:has\(\.rf-checkout-page\) \{\s+overflow-anchor: none;\s+\}\s+\}/)
  })
})

it("ticks with a choice, the 21+ box and a press", async () => {
  await open()
  await pick("shipping_option_id", "so_express")
  expect(tapTick).toHaveBeenCalledTimes(1)
  await fillAll()
  expect(tapTick).toHaveBeenCalledTimes(2)
  await press()
  expect(tapTick).toHaveBeenCalledTimes(3)
})

describe("before the script is there", () => {
  /** The page as the server sends it. `early` is what a shopper does to it before the script runs. */
  const hydrate = async (early: () => void, more: Partial<CheckoutScreenProps> = {}, account: unknown = null) => {
    host.remove()
    host = document.body.appendChild(document.createElement("div"))
    const screen = <CheckoutScreen {...propsOf({}, more, account)} />
    host.innerHTML = renderToString(screen)
    early()
    const problems: unknown[] = []
    await act(async () => { root = hydrateRoot(host, screen, { onRecoverableError: (error) => problems.push(error) }) })
    expect(problems).toEqual([])
  }
  const type = (name: string, value: string) => { field(name).value = value }
  const tick = (value: string) => { host.querySelector<HTMLInputElement>(`[value="${value}"]`)!.checked = true }

  it("a saved address can be picked: its fields follow", async () => {
    await hydrate(() => type("saved_address", "addr_home"), {}, customer)
    expect(field("saved_address").value).toBe("addr_home")
    expect(field("shipping_address.address_1").value).toBe("12 Oak St")
    expect(field("shipping_address.city").value).toBe("Los Angeles")
    // It came with the other address.
    expect(field("shipping_address.phone").value).toBe("")
  })

  it("an address can be typed: it stays, and is no longer the saved one", async () => {
    await hydrate(() => { type("saved_address", "addr_home"); type("shipping_address.address_1", "99 Elm St") }, {}, customer)
    expect(field("shipping_address.address_1").value).toBe("99 Elm St")
    expect(field("saved_address").value).toBe("")
  })

  it("nothing changes when nothing was done", async () => {
    await hydrate(() => {}, {}, customer)
    expect(field("saved_address").value).toBe("addr_work")
    expect(field("shipping_address.address_1").value).toBe("1 Main St")
  })

  it("the delivery and the payment method can be ticked: the button follows, and they are the shopper's on the next visit too", async () => {
    const both = { payments: [mainStore, cashApp] }
    await hydrate(() => { tick("so_express"); tick("pp_cashapp_default") }, both)
    expect(button().textContent).toBe("Place order · $85.00")
    goAway()
    await open({}, both)
    expect([ticked("shipping_option_id"), ticked("provider_id")]).toEqual(["so_express", "pp_cashapp_default"])
  })

  it("a field can have the focus: the bar with the button makes room for it", async () => {
    await hydrate(() => field("email").focus())
    expect(document.activeElement).toBe(field("email"))
    expect(host.querySelector(".rf-pay-bar")!.hasAttribute("data-away")).toBe(true)
  })

  it("the billing address can be opened by its tick", async () => {
    await hydrate(() => { field("same_as_billing").checked = false })
    expect(field("billing_address.city").closest("fieldset")!.hidden).toBe(false)
  })

  // React's own script in the page keeps a press until React is there, with the fields as they were.
  describe("a form that is sent", () => {
    const form = () => byId("checkout-form") as HTMLFormElement
    /** The one that a browser presses for Enter. */
    const first = () => Array.from(form().elements).find((one): one is HTMLButtonElement => one instanceof HTMLButtonElement && one.type === "submit")!
    const keep = (submitter: HTMLButtonElement) => {
      const data = new FormData(form())
      if (form().contains(submitter)) data.append(submitter.name, submitter.value)
      Object.assign(document, { $$reactFormReplay: [form(), submitter, data] })
    }
    const sendWith = (submitter: HTMLButtonElement) => {
      type("email", "ana@example.com")
      for (const [part, value] of Object.entries(home)) type(`shipping_address.${part}`, value)
      field("attested").checked = true
      keep(submitter)
    }
    beforeEach(() => jest.useRealTimers())
    afterEach(() => { Object.assign(document, { $$reactFormReplay: undefined }) })
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })

    it("by a press on the button orders, once", async () => {
      await hydrate(() => sendWith(button()))
      await settle()
      expect(submitCheckout).toHaveBeenCalledTimes(1)
      expect(sent().fields).toMatchObject({ email: "ana@example.com", "shipping_address.address_1": "12 Oak St", attested: "on" })
    })

    // The list was there before the script, and only the script fills in the fields.
    it("by a press on the button orders to the saved address that was picked before it", async () => {
      await hydrate(() => { type("saved_address", "addr_home"); field("attested").checked = true; keep(button()) }, {}, customer)
      await settle()
      expect(submitCheckout).toHaveBeenCalledTimes(1)
      expect(sent().fields).toMatchObject({ email: "ana@example.com", "shipping_address.address_1": "12 Oak St", "shipping_address.city": "Los Angeles" })
    })

    it("orders nothing when another saved address was picked after the press", async () => {
      await hydrate(() => { field("attested").checked = true; keep(button()); type("saved_address", "addr_home") }, {}, customer)
      await settle()
      expect(submitCheckout).not.toHaveBeenCalled()
      expect(field("shipping_address.address_1").value).toBe("12 Oak St")
    })

    it("orders nothing when something was changed after the press", async () => {
      await hydrate(() => { sendWith(button()); type("shipping_address.address_1", "99 Elm St") })
      await settle()
      expect(submitCheckout).not.toHaveBeenCalled()
      expect(field("shipping_address.address_1").value).toBe("99 Elm St")
    })

    it("by Enter in a field orders nothing", async () => {
      await hydrate(() => {
        // Safari passes over a button that is hidden or disabled, and takes the next one.
        expect([first().name, first().hidden, first().disabled, first().className]).toEqual(["entered", false, false, "sr-only"])
        sendWith(first())
      })
      await settle()
      expect(submitCheckout).not.toHaveBeenCalled()
    })
  })

  it("Enter orders nothing in the moment after it either", async () => {
    await open()
    await fillAll()
    const form = byId("checkout-form") as HTMLFormElement
    const submit = (submitter: Element | null) => act(async () => { form.dispatchEvent(Object.assign(new Event("submit", { bubbles: true, cancelable: true }), { submitter })) })
    await submit(form.querySelector('button[name="entered"]'))
    expect(submitCheckout).not.toHaveBeenCalled()
    await submit(button())
    expect(submitCheckout).toHaveBeenCalledTimes(1)
  })
})

describe("saved addresses", () => {
  it("opens with the default one and offers the others in a country the store ships to", async () => {
    await open({}, {}, customer)
    const select = byId("shipping-address-select") as HTMLSelectElement
    expect(select.value).toBe("addr_work")
    expect(Array.from(select.options).map((option) => option.text)).toEqual([
      "Enter another address",
      ...[home, work].map((item) => `${item.first_name} ${item.last_name}, ${item.address_1}, ${item.city}`),
    ])
    expect(field("shipping_address.city").value).toBe("Las Vegas")
    expect(field("shipping_address.phone").value).toBe("3105550100")
  })

  it("fills in the one that is picked, with its apartment and state, and an empty one for another address", async () => {
    await open({}, {}, customer)
    enter("saved_address", "addr_home")
    expect(field("shipping_address.address_2").value).toBe("Apt 4")
    expect(field("shipping_address.province").value).toBe("CA")
    // What was typed after that is another address, and picking the saved one brings it back.
    enter("shipping_address.address_1", "99 Elm St")
    expect(field("saved_address").value).toBe("")
    enter("saved_address", "addr_home")
    expect(field("shipping_address.address_1").value).toBe("12 Oak St")
    enter("saved_address", "")
    expect(field("shipping_address.address_1").value).toBe("")
    expect(field("shipping_address.country_code").value).toBe("us")
  })

  it("bring their phone number along and take it away again, but never one that was typed", async () => {
    await open({}, {}, customer)
    enter("saved_address", "addr_home")
    expect(field("shipping_address.phone").value).toBe("")
    enter("saved_address", "addr_work")
    expect(field("shipping_address.phone").value).toBe("3105550100")
    enter("shipping_address.phone", "4155550123")
    expect(field("saved_address").value).toBe("addr_work")
    enter("saved_address", "addr_home")
    expect(field("shipping_address.phone").value).toBe("4155550123")
  })

  it("take away what was wrong with the address, and nothing else", async () => {
    await open({}, {}, { ...customer, email: "" })
    enter("shipping_address.city", "")
    await press()
    expect(errorOf("shipping_address.city")).toBe("Enter your city.")
    enter("saved_address", "addr_home")
    expect(errorOf("shipping_address.city")).toBeUndefined()
    expect(errorOf("email")).toBe("Enter your email.")
    expect(errorOf("attested")).toBe("Confirm that you are 21 or older to continue.")
  })

  it("needs the tick and nothing else from a customer whose address is known", async () => {
    await open({}, {}, customer)
    await click("age-attest-checkbox")
    await press()
    expect(sent().fields).toMatchObject({ email: "ana@example.com", "shipping_address.city": "Las Vegas" })
    // The select is for the shopper: the server gets the address itself.
    expect(sent().fields).not.toHaveProperty("saved_address")
  })
})

describe("old addresses of the five steps", () => {
  it.each([
    ["delivery", "checkout-delivery"],
    ["shipping", "checkout-delivery"],
    ["age", "checkout-age"],
    ["payment", "checkout-payment"],
  ])("?step=%s opens at that part", async (step, id) => {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function () { scrolled.push(this) }
    await open({}, { step })
    expect(scrolled.map((one) => one.id)).toEqual([id])
    expect(document.activeElement?.id).toBe(`${id}-title`)
  })

  it("?step=review opens at what the shopper agrees to, above the button", async () => {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function () { scrolled.push(this) }
    await open({}, { step: "review" })
    expect(scrolled.map((one) => one.id)).toEqual(["checkout-terms"])
  })

  it.each(["address", "nonsense", undefined])("?step=%s opens at the top", async (step) => {
    await open({}, { step })
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
  })
})

describe("what is counted", () => {
  it("reports each part once, the options only when the parts before them are done", async () => {
    await open()
    await wait(600)
    await fillAll()
    await wait(600)
    await press()
    expect(jest.mocked(track).mock.calls.map(([event]) => event)).toEqual([
      { type: "checkout_step", step: "address" },
      { type: "checkout_step", step: "payment" },
      expect.objectContaining({ type: "add_shipping_info", option: "so_standard" }),
      { type: "payment_method", provider: "pp_cashapp_default" },
      expect.objectContaining({ type: "add_payment_info", provider: "pp_cashapp_default" }),
      { type: "checkout_step", step: "review" },
    ])
    expect(JSON.stringify(jest.mocked(track).mock.calls)).not.toMatch(/ana@example|Oak St/)
  })
})
