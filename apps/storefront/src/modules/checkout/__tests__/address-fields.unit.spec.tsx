/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import BillingAddress from "../components/billing_address"
import ShippingAddress from "../components/shipping-address"

let pickSaved: ((address: unknown) => void) | undefined
jest.mock("../components/address-select", () => function AddressSelectMock(p: { onSelect: (address: unknown) => void }) {
  pickSaved = p.onSelect
  return null
})

jest.mock("@medusajs/icons", () => ({ ChevronUpDown: () => null }))

let form: HTMLFormElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  form = document.createElement("form")
  document.body.append(form)
  root = createRoot(form)
  pickSaved = undefined
})
afterEach(() => { act(() => root.unmount()); form.remove() })

const region = { countries: [{ iso_2: "us", display_name: "United States" }] }
const address = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "Apt 4", postal_code: "90001", city: "Los Angeles", country_code: "us", province: "VIRGINIA", phone: null, company: null }
const cart = (shipping_address: unknown, billing_address: unknown = null) => ({ id: "cart_1", email: "ana@example.com", region, shipping_address, billing_address }) as never
const shipping = (value: unknown, customer: unknown = null) =>
  act(() => root.render(<ShippingAddress customer={customer as never} cart={cart(value)} checked onChange={() => undefined} />))
const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement & HTMLSelectElement
const sent = (name: string) => new FormData(form).get(name)

describe.each(["shipping_address", "billing_address"])("%s fields", (prefix) => {
  const show = (value: unknown) =>
    prefix === "shipping_address" ? shipping(value) : act(() => root.render(<BillingAddress cart={cart(null, value)} />))

  it("keep and send the apartment", () => {
    show(address)
    const apartment = field(`${prefix}.address_2`)
    expect(apartment.value).toBe("Apt 4")
    expect(apartment.required).toBe(false)
    expect(apartment.getAttribute("autocomplete")).toBe("address-line2")
    expect(sent(`${prefix}.address_2`)).toBe("Apt 4")
  })

  it("pick the state from a list, whatever way an older address spelled it", () => {
    show(address)
    const state = field(`${prefix}.province`)
    expect(state.tagName).toBe("SELECT")
    expect(state.required).toBe(true)
    expect(state.getAttribute("autocomplete")).toBe("address-level1")
    expect(state.value).toBe("VA")
    expect(sent(`${prefix}.province`)).toBe("VA")
  })

  it.each(["TEST", "", null])("ask again when the saved state is %p, never guess the first one", (province) => {
    show({ ...address, province })
    const state = field(`${prefix}.province`)
    expect(state.value).toBe("")
    expect(state.checkValidity()).toBe(false)
  })

  it("bring up the number and phone keyboards", () => {
    show({ country_code: "us" })
    expect(field(`${prefix}.postal_code`).inputMode).toBe("numeric")
    expect(field(`${prefix}.phone`).type).toBe("tel")
  })

  it("let an address in another country type its province", () => {
    show({ ...address, country_code: "ca", province: "Ontario" })
    const province = field(`${prefix}.province`)
    expect(province.tagName).toBe("INPUT")
    expect(province.value).toBe("Ontario")
    expect(province.required).toBe(false)
    expect(field(`${prefix}.postal_code`).inputMode).toBe("")
  })
})

it("a saved address brings its apartment and state along", () => {
  shipping({ country_code: "us" }, { first_name: "Ana", email: "ana@example.com", addresses: [{ id: "addr_1", ...address }] })
  expect(field("shipping_address.address_2").value).toBe("")
  act(() => pickSaved!(address))
  expect(sent("shipping_address.address_2")).toBe("Apt 4")
  expect(sent("shipping_address.province")).toBe("VA")
})
