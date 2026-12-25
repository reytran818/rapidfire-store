/** @jest-environment jsdom */
// The whole address step as a shopper uses it: type, pick, press Continue, lose the connection, press again.
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"

const sent: Array<Record<string, string>> = []
let answer: () => Promise<unknown>
jest.mock("@lib/bag/actions", () => ({
  setAddresses: async (_state: unknown, form: FormData) => {
    sent.push(Object.fromEntries(Array.from(form.entries()).map(([k, v]) => [k, String(v)])))
    return answer()
  },
}))
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("step=address"),
  useRouter: () => ({ push() {}, refresh() {} }),
  usePathname: () => "/us/checkout",
  unstable_rethrow: () => undefined,
}))
jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
let offered: Array<{ id: string }> = []
jest.mock("../components/address-select", () => function AddressSelectMock(p: { addresses: Array<{ id: string }> }) {
  offered = p.addresses
  return null
})

import Addresses from "../components/addresses"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  sent.length = 0
  offered = []
  answer = lost
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const lost = async () => { throw new TypeError("Failed to fetch") }
const region = { countries: [{ iso_2: "us", display_name: "United States" }] }
const saved = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "Apt 4", postal_code: "89101", city: "Las Vegas", country_code: "us", province: "NV" }
const open = (cart: object, customer: unknown = null) =>
  act(async () => { root.render(<Addresses stepNumber={1} cart={{ id: "cart_1", region, ...cart } as never} customer={customer as never} />) })
const field = (name: string) => host.querySelector(`[name="${name}"]`) as HTMLInputElement & HTMLSelectElement
const enter = (name: string, value: string) =>
  act(() => {
    const el = field(name)
    const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }))
  })
const press = async (id: string) => {
  await act(async () => { (host.querySelector(`[data-testid="${id}"]`) as HTMLElement).click() })
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
}
const fill = (prefix: string, state: string) => {
  const address = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "Apt 4", postal_code: "90001", city: "Los Angeles", province: state }
  for (const [name, value] of Object.entries(address)) enter(`${prefix}.${name}`, value)
}
const message = () => host.querySelector('[data-testid="address-error-message"]')?.textContent
const newCart = { email: "", shipping_address: { country_code: "us" }, billing_address: null }

it("sends the state that was picked again after a save got lost, not the first of the list", async () => {
  await open(newCart)
  fill("shipping_address", "CA")
  enter("email", "ana@example.com")
  await press("submit-address-button")
  expect(sent).toHaveLength(1)
  expect(message()).toBe("We could not save your address. Please try again.")
  expect(field("shipping_address.province").value).toBe("CA")

  answer = async () => ({ ok: false, message: "Choose your state." })
  await press("submit-address-button")
  expect(sent[1]).toEqual(sent[0])
  expect(sent[1]).toMatchObject({ "shipping_address.province": "CA", "shipping_address.address_2": "Apt 4", "shipping_address.city": "Los Angeles", email: "ana@example.com", same_as_billing: "on" })
  expect(message()).toBe("Choose your state.")
})

it("keeps a separate billing address after a save got lost", async () => {
  await open(newCart)
  fill("shipping_address", "CA")
  enter("email", "ana@example.com")
  await press("billing-address-checkbox")
  enter("billing_address.country_code", "us")
  fill("billing_address", "TX")
  await press("submit-address-button")
  expect(host.querySelector<HTMLInputElement>('[data-testid="billing-address-checkbox"]')!.checked).toBe(false)
  await press("submit-address-button")
  expect(sent).toHaveLength(2)
  for (const form of sent) {
    expect(form).toMatchObject({ "shipping_address.province": "CA", "billing_address.province": "TX", "billing_address.address_2": "Apt 4" })
    expect(form).not.toHaveProperty("same_as_billing")
  }
})

it("Edit opens with the saved apartment and state, and keeps them through a lost save", async () => {
  await open({ email: "ana@example.com", shipping_address: saved, billing_address: saved })
  await press("submit-address-button")
  await press("submit-address-button")
  expect(sent).toHaveLength(2)
  for (const form of sent) expect(form).toMatchObject({ "shipping_address.address_2": "Apt 4", "shipping_address.province": "NV" })
})

it("keeps a half-typed address when the cart is read again, for example after a promotion code", async () => {
  await open(newCart)
  fill("shipping_address", "CA")
  enter("email", "ana@example.com")
  await open({ ...newCart, promotions: [{ code: "FIRE20" }] })
  expect(field("shipping_address.address_1").value).toBe("12 Oak St")
  expect(field("shipping_address.province").value).toBe("CA")
  expect(field("email").value).toBe("ana@example.com")
})

it("opens with the email of a signed-in customer, and with the one saved on the cart when there is one", async () => {
  const customer = { first_name: "Ana", email: "ana@example.com", addresses: [] }
  await open(newCart, customer)
  expect(field("email").value).toBe("ana@example.com")
  act(() => root.render(null))
  await open({ ...newCart, email: "other@example.com" }, customer)
  expect(field("email").value).toBe("other@example.com")
})

it("offers only saved addresses in a country the store ships to", async () => {
  await open(newCart, { first_name: "Ana", email: "ana@example.com", addresses: [{ id: "addr_us", ...saved }, { id: "addr_ph", ...saved, country_code: "ph", province: "Davao del Sur" }] })
  expect(offered.map((a) => a.id)).toEqual(["addr_us"])
})
