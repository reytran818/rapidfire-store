/** @jest-environment jsdom */
// The address dialogs offer the checkout's State list, and an empty Save says what is missing under each field and
// puts the focus on the first one instead of sending anything.
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"

const sent: Array<Array<[string, string]>> = []
jest.mock("@lib/data/customer", () => {
  const action = async (_s: unknown, f: FormData) => {
    sent.push(Array.from(f.entries()).map(([k, v]): [string, string] => [k, String(v)]))
    return { success: true, error: null }
  }
  return { addCustomerAddress: action, updateCustomerAddress: action, deleteCustomerAddress: async () => ({ ok: true }) }
})
jest.mock("next/navigation", () => ({ unstable_rethrow: () => undefined, useParams: () => ({ countryCode: "us" }), useRouter: () => ({ refresh() {}, push() {} }) }))
jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
jest.mock("../components/address-card/address-modal-title", () => () => null)
jest.mock("@modules/common/components/modal", () => {
  const Part = ({ children }: { children: React.ReactNode }) => <div>{children}</div>
  return Object.assign(({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) => (isOpen ? <div>{children}</div> : null), { Title: Part, Body: Part, Footer: Part, Description: Part })
})

import AddAddress from "../components/address-card/add-address"
import EditAddress from "../components/address-card/edit-address-modal"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  sent.length = 0
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const region = { id: "reg_us", countries: [{ iso_2: "us", display_name: "United States" }] } as never
const address = { id: "addr_1", first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "", postal_code: "90001", city: "Los Angeles", country_code: "us", province: "California", phone: "", company: "" }
const open = async (element: React.ReactElement, button: string) => {
  await act(async () => { root.render(element) })
  await act(async () => { (host.querySelector(`[data-testid="${button}"]`) as HTMLElement).click() })
  return host.querySelector("form")!
}
const submit = (form: HTMLFormElement) => act(async () => { form.requestSubmit(); await new Promise((r) => setTimeout(r, 10)) })
const type = (form: HTMLFormElement, name: string, value: string) => act(async () => {
  const el = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
})

it("State is the checkout's list of 50 states and DC, not free text", async () => {
  const form = await open(<AddAddress region={region} addresses={[]} />, "add-address-button")
  const state = form.elements.namedItem("province") as HTMLSelectElement
  expect(state.tagName).toBe("SELECT")
  expect(Array.from(state.options).filter((o) => o.value).length).toBe(51)
})

it("an old address saved with the state spelled out opens with that state chosen", async () => {
  const form = await open(<EditAddress region={region} address={address as never} />, "address-edit-button")
  expect((form.elements.namedItem("province") as HTMLSelectElement).value).toBe("CA")
})

it("an empty Save sends nothing, says what is missing under each field and focuses the first", async () => {
  const form = await open(<AddAddress region={region} addresses={[]} />, "add-address-button")
  await submit(form)
  expect(sent).toHaveLength(0)
  const messages = Array.from(host.querySelectorAll('[data-testid="field-error"]')).map((el) => el.textContent)
  expect(messages).toEqual(["Enter a first name.", "Enter a last name.", "Enter a street address.", "Enter a city.", "Choose a state.", "Enter a ZIP code."])
  expect(document.activeElement).toBe(form.elements.namedItem("first_name"))
  expect((form.elements.namedItem("first_name") as HTMLElement).getAttribute("aria-invalid")).toBe("true")
})

it("a message goes when its field is filled, and a complete address is sent", async () => {
  const form = await open(<AddAddress region={region} addresses={[]} />, "add-address-button")
  await submit(form)
  await type(form, "first_name", "Ana")
  expect(host.textContent).not.toContain("Enter a first name.")
  expect(host.textContent).toContain("Enter a last name.")
  for (const [name, value] of [["last_name", "Diaz"], ["address_1", "12 Oak St"], ["city", "Los Angeles"], ["province", "CA"], ["postal_code", "90001"]]) await type(form, name, value)
  await submit(form)
  expect(sent).toHaveLength(1)
  expect(Object.fromEntries(sent[0]).province).toBe("CA")
})

it("a saved state that is on no list stays as it is when something else is changed", async () => {
  const form = await open(<EditAddress region={region} address={{ ...address, province: "Armed Forces" } as never} />, "address-edit-button")
  expect((form.elements.namedItem("province") as HTMLSelectElement).value).toBe("Armed Forces")
  await type(form, "phone", "5555550100")
  await submit(form)
  expect(sent).toHaveLength(1)
  expect(Object.fromEntries(sent[0])).toMatchObject({ province: "Armed Forces", phone: "5555550100" })
})
