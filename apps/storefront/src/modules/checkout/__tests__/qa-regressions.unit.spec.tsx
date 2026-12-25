/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, Root } from "react-dom/client"
import CheckoutLayout from "../../../app/[countryCode]/(checkout)/layout"
import ShippingAddress from "../components/shipping-address"
import AgeGate from "@modules/layout/components/age-gate"
import Thumbnail from "@modules/products/components/thumbnail"

jest.mock("next/navigation", () => ({
  usePathname: () => "/us/store",
  useParams: () => ({ countryCode: "us" }),
}))
jest.mock("next/link", () => function TestLink(props: React.ComponentPropsWithoutRef<"a">) {
  return <a {...props} />
})
jest.mock("@modules/design", () => ({
  ActionButton: React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<"button"> & { fullWidth?: boolean }>(
    function Button({ fullWidth: _fullWidth, ...props }, ref) { return <button {...props} ref={ref} /> }
  ),
}))
jest.mock("next/image", () => ({
  __esModule: true,
  getImageProps: jest.requireActual("next/image").getImageProps,
  default: ({ fill: _fill, ...props }: React.ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean }) => React.createElement("img", props),
}))
jest.mock("../components/address-select", () => () => null)
jest.mock("../components/country-select", () => () => null)
jest.mock("../components/state-field", () => () => null)
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
it("keeps the email label separate from its validation hint", () => {
  act(() => root.render(<ShippingAddress customer={null} cart={null} checked onChange={() => undefined} />))
  const email = host.querySelector<HTMLInputElement>('input[name="email"]')!
  expect(email.getAttribute("aria-label")).toBe("Email")
  expect(host.querySelector(`label[for="${email.id}"]`)?.textContent).toBe("Email*")
  expect(document.getElementById(email.getAttribute("aria-describedby")!)?.textContent).toBe("Enter a valid email address.")
  expect(email.title).toBe("")
})
it("names the age dialog with an h2, leaving the catalog page its own h1", () => {
  act(() => root.render(<AgeGate />))
  const dialog = host.querySelector('[role="dialog"]')!
  const title = document.getElementById(dialog.getAttribute("aria-labelledby")!)!
  expect(title.tagName).toBe("H2")
  expect(host.querySelectorAll("h1")).toHaveLength(0)
})
it("gives square bag and checkout thumbnails a compact image size", () => {
  act(() => root.render(<Thumbnail size="square" sizes="64px" thumbnail="https://cdn.example.com/photo.jpg" />))
  expect(host.querySelector("img")?.getAttribute("sizes")).toBe("64px")
})

it("keeps checkout's home mark accessible without loading the obsolete wordmark", () => {
  act(() => root.render(<CheckoutLayout><h1>Checkout</h1></CheckoutLayout>))
  const nav = host.querySelector('nav[aria-label="Checkout"]')!
  const home = nav.querySelector('a[aria-label="Rapid Fire home"]')
  expect(home?.getAttribute("href")).toBe("/us/")
  expect(nav.querySelector('img[src*="rapid-fire-wordmark"]')).toBeNull()
})
