/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import MobileCheckoutBar from ".."

let pathname = "/us"
let params = new URLSearchParams()
let bag: {
  count: number
  subtotal: number
  cart: {
    total: number
    currency_code: string
  }
  isOpen: boolean
  busy: boolean
  totalsSettled: boolean
  belowMinimum: boolean
  overStock: boolean
  openBag: () => void
}

jest.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => params,
}))
jest.mock("@lib/hooks/use-url-search", () => ({ useStaticSearchParams: () => params }))
jest.mock("@lib/context/bag-context", () => ({ useBag: () => bag }))
jest.mock("@modules/design", () => ({ BagIcon: () => null }))


let root: Root
let host: HTMLDivElement
const render = () => {
  act(() => root.render(React.createElement(MobileCheckoutBar)))
  return host.innerHTML
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  pathname = "/us"
  params = new URLSearchParams()
  bag = {
    count: 2, subtotal: 40, cart: { total: 32.99, currency_code: "usd" },
    isOpen: false, busy: false, totalsSettled: true, belowMinimum: false, overStock: false,
    openBag: jest.fn(),
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it("shows the charged server total, including adjustments, rather than the item subtotal", () => {
  const html = render()
  expect(html).toContain("$32.99")
  expect(html).not.toContain("$40.00")
  expect(html).toContain("2 items")
  expect(html).toContain("View cart")
})

it("does not show an old total while a quantity change is settling", () => {
  bag.totalsSettled = false
  bag.busy = true
  expect(render()).not.toContain("$32.99")
  expect(render()).toContain("Updating")
  expect(render()).toContain("View cart")
})

it.each(["product=sample", "bag=1", "search=1", "address=1", "filters=1", "menu=1"])(
  "hides behind the %s overlay", (query) => {
    params = new URLSearchParams(query)
    expect(render()).toBe("")
  }
)

it.each(["/us/cart", "/us/checkout", "/us/checkout/payment"])("hides on %s", (path) => {
  pathname = path
  expect(render()).toBe("")
})

it("hides for an empty bag", () => {
  bag.count = 0
  expect(render()).toBe("")
})
