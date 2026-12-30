/** @jest-environment jsdom */
import React, { act, Suspense, useState } from "react"
import { createRoot, Root } from "react-dom/client"
import CheckoutForm from "../index"
import { listCartShippingMethods } from "@lib/data/fulfillment"
import { listCartPaymentMethods } from "@lib/data/payment"

// A failed shipping or payment read used to render nothing: the checkout page showed the summary with no form and no
// message. An EMPTY list is not a failure and still renders the form.

const mockRouter = { refresh: jest.fn(), push: jest.fn(), replace: jest.fn() }
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter, redirect: jest.fn() }))
jest.mock("@lib/constants", () => ({ isSelectablePaymentProvider: () => true, paymentInfoMap: {} }))
jest.mock("@lib/data/affiliate", () => ({ getAffiliateConfig: async () => null }))
jest.mock("@lib/data/customer", () => ({ retrieveCustomer: async () => null }))
jest.mock("@lib/data/deals", () => ({ getPricingRules: async () => ({}) }))
jest.mock("@lib/data/delivery", () => ({ getDeliveryWindows: async () => ({ enabled: false }) }))
jest.mock("@lib/data/fulfillment", () => ({ listCartShippingMethods: jest.fn() }))
jest.mock("@lib/data/main-store", () => ({ mainStoreJoined: async () => null, handOverState: jest.fn() }))
jest.mock("@lib/data/payment", () => ({ listCartPaymentMethods: jest.fn() }))
// The contact channels come from Shop settings (a read of the store API); none here.
jest.mock("@lib/data/shop-info", () => ({ getContact: async () => ({ channels: [], hours: null }) }))
jest.mock("@modules/affiliate/referral-code-field", () => () => null)
jest.mock("@modules/checkout/components/discount-code", () => () => null)
jest.mock("@modules/checkout/components/one-screen", () => function Screen() { return <input aria-label="Email" /> })
jest.mock("@modules/checkout/components/one-screen/summary", () => () => null)
jest.mock("@modules/checkout/components/order-items", () => () => null)
jest.mock("@modules/checkout/components/payment-step", () => () => null)
jest.mock("@modules/checkout/components/store-credit", () => () => null)
jest.mock("@modules/common/components/localized-client-link/outer", () => () => null)

const URL_WITH_RETURN = "/us/checkout?step=payment&payment_return=abc"

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  jest.resetAllMocks()
  window.history.replaceState(null, "", URL_WITH_RETURN)
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const buildForm = async (shipping: unknown, payment: unknown) => {
  jest.mocked(listCartShippingMethods).mockResolvedValue(shipping as never)
  jest.mocked(listCartPaymentMethods).mockResolvedValue(payment as never)
  return CheckoutForm({
    cart: { id: "cart_a", currency_code: "usd" } as Parameters<typeof CheckoutForm>[0]["cart"],
    countryCode: "us",
    step: "payment",
  })
}

/** The checkout, which here is one field. */
const emailField = () => host.querySelector<HTMLInputElement>('[aria-label="Email"]')

const renderForm = async (shipping: unknown, payment: unknown) => {
  const element = await buildForm(shipping, payment)
  await act(async () => {
    root.render(element)
  })
}

// Stands in for the server render that router.refresh() waits on: the transition stays pending until land() delivers
// the next tree. React keeps the client components that are in the same place, as it does with a new server payload.
const renderServerPage = async () => {
  let page = await buildForm(null, null)
  let next: { promise: Promise<void>; landed: boolean; land: (tree: typeof page) => void }
  let requestRender = () => {}
  function ServerPage() {
    const [requested, setRequested] = useState(0)
    requestRender = () => setRequested((n) => n + 1)
    if (requested && !next.landed) {
      throw next.promise
    }
    return page
  }
  mockRouter.refresh.mockImplementation(() => {
    let resolve = () => {}
    next = {
      promise: new Promise<void>((done) => {
        resolve = done
      }),
      landed: false,
      land: (tree) => {
        page = tree
        next.landed = true
        resolve()
      },
    }
    requestRender()
  })
  await act(async () => {
    root.render(
      <Suspense fallback="loading">
        <ServerPage />
      </Suspense>
    )
  })
  return {
    land: async (shipping: unknown, payment: unknown) => {
      const tree = await buildForm(shipping, payment)
      await act(async () => next.land(tree))
    },
  }
}

const alertBox = () => host.querySelector('[data-testid="checkout-options-error"]')
const status = () => host.querySelector('[role="status"]')
const retryButton = () => host.querySelector("button") as HTMLButtonElement
const click = () => act(async () => retryButton().click())
const STILL_FAILING = "Checkout options still won’t load. Check your connection and try again."

it.each<[string, unknown, unknown]>([
  ["shipping methods", null, []],
  ["payment methods", [], null],
  ["both lists", null, null],
])("shows the load error instead of a blank page when %s could not be read", async (_name, shipping, payment) => {
  await renderForm(shipping, payment)

  const box = alertBox()
  expect(box).not.toBeNull()
  expect(box!.getAttribute("role")).toBe("alert")
  expect(box!.querySelector("h2")!.textContent).toBe("Checkout didn’t load")
  expect(box!.textContent).not.toContain("Your items are still saved")
  expect(retryButton().textContent).toBe("Reload options")
  expect(emailField()).toBeNull()
})

it.each<[string, unknown[], unknown[]]>([
  ["loaded", [{ id: "so_a" }], [{ id: "pp_a" }]],
  ["empty", [], []],
])("renders the form and no error when both lists are %s", async (_name, shipping, payment) => {
  await renderForm(shipping, payment)

  expect(alertBox()).toBeNull()
  expect(emailField()).not.toBeNull()
})

// Every save draws the page again. One failed read there took the whole form away, with everything typed into it.
it("keeps the form and what was typed when a later read fails, and takes the next good one", async () => {
  await renderForm([], [])
  const field = emailField()!
  field.value = "ana@example.com"
  for (const [shipping, payment] of [[null, []], [[], null], [[], []]]) {
    await renderForm(shipping, payment)
    expect(alertBox()).toBeNull()
    expect(emailField()).toBe(field)
    expect(field.value).toBe("ana@example.com")
  }
})

it("Try again re-reads the page at the same URL and cannot be pressed again while it runs", async () => {
  const server = await renderServerPage()

  retryButton().focus()
  await click()

  expect(mockRouter.refresh).toHaveBeenCalledTimes(1)
  expect(retryButton().textContent).toBe("Trying again...")
  expect(retryButton().getAttribute("aria-disabled")).toBe("true")
  // Stays focusable, so keyboard focus is not thrown away while the read runs.
  expect(retryButton().disabled).toBe(false)
  expect(document.activeElement).toBe(retryButton())

  await click()
  expect(mockRouter.refresh).toHaveBeenCalledTimes(1)

  await server.land(null, null)

  expect(retryButton().textContent).toBe("Reload options")
  expect(retryButton().getAttribute("aria-disabled")).toBe("false")
  expect(mockRouter.push).not.toHaveBeenCalled()
  expect(mockRouter.replace).not.toHaveBeenCalled()
  expect(window.location.pathname + window.location.search).toBe(URL_WITH_RETURN)
})

// A retry that fails again returns the identical alert, so without this nothing new is shown or announced (WCAG 4.1.3).
it("says in a status region that checkout still could not be loaded, again after every failed retry", async () => {
  const server = await renderServerPage()
  const region = status()
  // Present and empty before any attempt, so screen readers announce text put into it later.
  expect(region).not.toBeNull()
  expect(region!.textContent).toBe("")

  retryButton().focus()
  for (let attempt = 0; attempt < 3; attempt++) {
    await click()
    expect(region!.textContent).toBe("")
    await server.land(null, null)
    expect(status()).toBe(region)
    expect(region!.textContent).toBe(STILL_FAILING)
    expect(document.activeElement).toBe(retryButton())
  }
})

it("never shows the still-failing text when the retry succeeds", async () => {
  const server = await renderServerPage()
  const seen: string[] = []
  const observer = new MutationObserver(() => seen.push(host.textContent ?? ""))
  observer.observe(host, { subtree: true, childList: true, characterData: true })

  await click()
  await server.land([], [])
  await act(async () => {})
  observer.disconnect()

  expect(seen.length).toBeGreaterThan(0)
  expect(seen.filter((text) => text.includes(STILL_FAILING))).toEqual([])
  expect(alertBox()).toBeNull()
  expect(status()).toBeNull()
  expect(emailField()).not.toBeNull()
})
