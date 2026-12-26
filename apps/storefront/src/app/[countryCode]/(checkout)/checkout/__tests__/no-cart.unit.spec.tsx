/** @jest-environment jsdom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { redirect } from "next/navigation"
import { placeOrder } from "@lib/bag/actions"
import { readOwnCart } from "@lib/data/own-cart"
import CheckoutForm from "@modules/checkout/templates/checkout-form"
import Checkout from "../page"

jest.mock("next/navigation", () => ({ ...jest.requireActual("next/navigation"), redirect: jest.fn(() => { throw new Error("NEXT_REDIRECT") }) }))
jest.mock("@lib/data/own-cart", () => ({ readOwnCart: jest.fn() }))
jest.mock("@lib/bag/actions", () => ({ placeOrder: jest.fn() }))
jest.mock("@lib/tracking/track", () => ({ track: jest.fn() }))
jest.mock("@modules/checkout/templates/checkout-form", () => jest.fn(() => <input aria-label="Email" />))
jest.mock("@modules/tracking/commerce-trackers", () => ({ TrackCheckout: function TrackMock() { return null } }))
jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
jest.mock("@modules/common/components/localized-client-link", () => mockLink)
jest.mock("@modules/common/components/localized-client-link/outer", () => mockLink)
function mockLink({ href, children, ...props }: { href: string; children?: React.ReactNode }) {
  return <a href={`/us${href}`} {...props}>{children}</a>
}

const params = Promise.resolve({ countryCode: "us" })
const searchParams = Promise.resolve({})
const cart = { id: "cart_1", total: 10, currency_code: "usd", items: [{ id: "line_1", quantity: 1 }] }

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.clearAllMocks()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
/** Draws the page; once more for what every save does. */
const draw = async (address: Awaited<Parameters<typeof Checkout>[0]["searchParams"]> = {}) => {
  const page = await Checkout({ params, searchParams: Promise.resolve(address) })
  await act(async () => root.render(page))
}
const alert = () => host.querySelector('[role="alert"]')

describe("checkout without a readable cart", () => {
  it.each([
    ["no cart", null],
    ["nothing in the cart", { ...cart, items: [], total: 12.99 }],
  ])("sends a shopper with %s to the cart page, never to an order button or Page not found", async (_what, read) => {
    jest.mocked(readOwnCart).mockResolvedValue(read as never)
    await expect(Checkout({ params, searchParams })).rejects.toThrow("NEXT_REDIRECT")
    expect(redirect).toHaveBeenCalledWith("/us/cart")
  })

  it("says the cart could not be loaded when the read fails, without a redirect", async () => {
    jest.mocked(readOwnCart).mockRejectedValue(new Error("timeout"))
    await draw()
    expect(alert()?.textContent).toContain("We could not load your cart")
    expect(redirect).not.toHaveBeenCalled()
  })

  it("keeps the page and what was typed when only a later read fails", async () => {
    jest.mocked(readOwnCart).mockResolvedValue(cart as never)
    await draw()
    const field = host.querySelector<HTMLInputElement>('[aria-label="Email"]')!
    field.value = "ana@example.com"
    jest.mocked(readOwnCart).mockRejectedValue(new Error("timeout"))
    await draw()
    expect(alert()).toBeNull()
    expect(host.querySelector('[aria-label="Email"]')).toBe(field)
    expect(field.value).toBe("ana@example.com")
  })
})

it("gives the form the cart and what the address asks for, once", async () => {
  jest.mocked(readOwnCart).mockResolvedValue(cart as never)
  await draw({ step: ["age", "payment"], pm: "pp_a" })
  expect(jest.mocked(CheckoutForm).mock.calls[0][0]).toEqual({ cart, countryCode: "us", step: "age", pm: "pp_a" })
})

// The answer to a press got lost, or the order was placed on another device: this browser still holds the cart.
describe("a cart that is an order already", () => {
  const button = () => host.querySelector<HTMLButtonElement>('[data-testid="checkout-see-order"]')!
  beforeEach(() => { jest.mocked(readOwnCart).mockResolvedValue({ ...cart, completed_at: "2026-12-26T10:00:00.000Z" } as never) })

  it("is said to be one, with the way to it, and is never offered for sale again", async () => {
    await draw()
    expect(host.querySelector("h1")?.textContent).toBe("This cart was ordered already")
    expect(CheckoutForm).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
    // Completing it once more gives its one order, and the action goes there.
    jest.mocked(placeOrder).mockReturnValue(new Promise(() => {}))
    await act(async () => button().click())
    expect(jest.mocked(placeOrder).mock.calls).toEqual([["cart_1"]])
    expect(button().textContent).toBe("Opening your order…")
  })

  it.each([
    ["is refused", () => jest.mocked(placeOrder).mockResolvedValue({ ok: false, outcome: "refused", message: "Internal words" })],
    ["got lost", () => jest.mocked(placeOrder).mockRejectedValue(new TypeError("Failed to fetch"))],
  ])("can be asked for again when the answer %s", async (_what, fail) => {
    await draw()
    fail()
    await act(async () => button().click())
    expect(alert()?.textContent).toBe("We could not open your order. Check your email for it, or try again.")
    expect(button().textContent).toBe("See your order")
  })
})
