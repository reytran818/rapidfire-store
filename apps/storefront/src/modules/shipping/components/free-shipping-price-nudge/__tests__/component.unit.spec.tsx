/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import ShippingPriceNudge from "../index"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
jest.mock("@modules/common/components/ui", () => ({ clx: (...c: unknown[]) => c.filter(Boolean).join(" ") }))
jest.mock("@modules/design", () => ({ CheckIcon: () => <svg /> }))
jest.mock("@lib/data/cart-tip", () => ({ getCartTip: jest.fn() }))
jest.mock("@lib/context/bag-context", () => ({ useOptionalBag: () => null }))

const rule = (operator: string, value: string) => ({ attribute: "item_total", operator, value })
const options = [
  {
    id: "so_1",
    prices: [
      { currency_code: "usd", amount: 12.99, price_rules: [] },
      { currency_code: "usd", amount: 3.99, price_rules: [rule("gte", "99"), rule("lt", "149")] },
      { currency_code: "usd", amount: 0, price_rules: [rule("gte", "149")] },
    ],
  },
] as never

const cartOf = (item_total: number) => ({ item_total, currency_code: "usd" }) as never

describe("ShippingPriceNudge", () => {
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
  const render = (total: number) =>
    act(() => root.render(<ShippingPriceNudge cart={cartOf(total)} shippingOptions={options} />))
  const live = () => host.querySelector('[role="status"]')?.textContent

  test("announces nothing on mount", () => {
    render(50)
    expect(live()).toBe("")
    expect(host.textContent).toContain("$49.00 to go for $3.99 shipping")
  })

  test("a change inside a tier does not announce", () => {
    render(50)
    render(60)
    expect(live()).toBe("")
  })

  test("crossing a tier announces once", () => {
    render(50)
    render(100)
    expect(live()).toBe("Shipping on this cart is $3.99.")
    expect(host.querySelector("p")?.textContent).toBe("$49.00 to go for free shipping")
    render(150)
    expect(live()).toBe("Your cart gets free shipping.")
  })

  test("shows nothing when the options cannot be read", () => {
    act(() => root.render(<ShippingPriceNudge cart={cartOf(50)} shippingOptions={[]} />))
    expect(host.innerHTML).toBe("")
  })
})
