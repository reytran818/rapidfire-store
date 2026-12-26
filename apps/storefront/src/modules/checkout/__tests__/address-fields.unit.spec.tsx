/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { checkoutDetails } from "@lib/util/checkout-view"
import { AddressFields } from "../components/one-screen/fields"

let form: HTMLFormElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  form = document.createElement("form")
  document.body.append(form)
  root = createRoot(form)
})
afterEach(() => { act(() => root.unmount()); form.remove() })

const countries = [{ iso_2: "us", display_name: "United States" }, { iso_2: "ca", display_name: "Canada" }]
const address = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "Apt 4", postal_code: "90001", city: "Los Angeles", country_code: "us", province: "VIRGINIA", phone: null, company: null }
const other = { ...address, address_1: "1 Main St" }
const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement & HTMLSelectElement
const sent = (name: string) => new FormData(form).get(name)
const choose = (name: string, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(field(name), value)
  field(name).dispatchEvent(new Event("change", { bubbles: true }))
})

describe.each(["shipping", "billing"] as const)("%s address fields", (use) => {
  const prefix = `${use}_address` as const
  const show = (value: unknown, offered = countries) => {
    // The way the cart reaches the form, through the rules of the server.
    const addresses = use === "shipping" ? { shipping_address: value } : { shipping_address: other, billing_address: value }
    const details = checkoutDetails({ id: "cart_1", region: { countries: offered }, ...addresses } as never, null)
    act(() => root.render(<AddressFields prefix={prefix} use={use} values={details[use]} countries={details.countries} errors={{}} />))
  }

  it("keep and send the apartment", () => {
    show(address)
    const apartment = field(`${prefix}.address_2`)
    expect(apartment.value).toBe("Apt 4")
    expect(apartment.required).toBe(false)
    expect(apartment.getAttribute("autocomplete")).toBe(`${use} address-line2`)
    expect(sent(`${prefix}.address_2`)).toBe("Apt 4")
  })

  it("pick the state from a list, whatever way an older address spelled it", () => {
    show(address)
    const state = field(`${prefix}.province`)
    expect(state.tagName).toBe("SELECT")
    expect(state.required).toBe(true)
    expect(state.getAttribute("autocomplete")).toBe(`${use} address-level1`)
    expect(state.value).toBe("VA")
    expect(sent(`${prefix}.province`)).toBe("VA")
  })

  it.each(["TEST", "", null])("ask again when the saved state is %p, never guess the first one", (province) => {
    show({ ...address, province })
    expect(field(`${prefix}.province`).value).toBe("")
    expect(field(`${prefix}.province`).checkValidity()).toBe(false)
  })

  it("bring up the number keyboard for the ZIP code", () => {
    show({ country_code: "us" })
    expect(field(`${prefix}.postal_code`).inputMode).toBe("numeric")
  })

  it("let an address in another country type its province, or leave it out", () => {
    show({ ...address, country_code: "ca", province: "Ontario" })
    const province = field(`${prefix}.province`)
    expect(province.tagName).toBe("INPUT")
    expect(province.value).toBe("Ontario")
    expect(province.required).toBe(false)
    expect(field(`${prefix}.postal_code`).inputMode).toBe("")
  })

  it("have the only country chosen, and ask when there are several", () => {
    show(null, countries.slice(0, 1))
    expect(field(`${prefix}.country_code`).value).toBe("us")
    show(null)
    act(() => root.render(null))
    show(null)
    expect(field(`${prefix}.country_code`).value).toBe("")
    expect(field(`${prefix}.country_code`).checkValidity()).toBe(false)
  })

  it("ask for the state again when the country changes, and keep everything else", () => {
    show(address)
    choose(`${prefix}.country_code`, "ca")
    expect(field(`${prefix}.province`).value).toBe("")
    choose(`${prefix}.country_code`, "us")
    expect(field(`${prefix}.province`).tagName).toBe("SELECT")
    expect(field(`${prefix}.address_1`).value).toBe("12 Oak St")
  })

  it("name every field for screen readers and for the browser's own address book", () => {
    show(address)
    for (const element of Array.from(form.querySelectorAll<HTMLInputElement>("input, select"))) {
      expect(form.querySelector(`label[for="${element.id}"]`)?.textContent).toBeTruthy()
      expect(element.getAttribute("autocomplete")).toMatch(new RegExp(`^${use} [a-z0-9-]+$`))
    }
  })
})
