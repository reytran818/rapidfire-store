import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

// The cart page says how much is missing for the order minimum and holds Checkout back, as the cart sheet does.
let mockMinimum = 0
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({ orderMinimum: mockMinimum }) }))
jest.mock("@modules/common/components/cart-totals", () => () => null)
jest.mock("@modules/checkout/components/discount-code", () => () => null)
jest.mock("@modules/checkout/components/store-credit", () => () => null)
jest.mock("@modules/common/components/localized-client-link", () => {
  const Link = ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>
  return Link
})

import Summary from "../summary"

const html = (minimum: number, item_subtotal: number) => {
  mockMinimum = minimum
  return renderToStaticMarkup(<Summary cart={{ id: "cart_1", currency_code: "usd", item_subtotal } as never} />)
}

it("below the minimum: says the missing amount and the button is not a link", () => {
  const page = html(150, 90.5)
  expect(page).toContain("Add $59.50 to reach the $150.00 order minimum.")
  expect(page).toContain("Add $59.50 to check out")
  expect(page).toMatch(/<button[^>]*disabled/)
  expect(page).not.toContain('href="/checkout"')
})

it.each([[0, 5], [150, 150], [150, 149.999999999], [150, 200]])("minimum %d, items %d: plain Checkout link", (minimum, items) => {
  const page = html(minimum, items)
  expect(page).toContain('href="/checkout"')
  expect(page).not.toContain("order minimum")
})
