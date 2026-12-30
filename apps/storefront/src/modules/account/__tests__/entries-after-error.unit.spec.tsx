/** @jest-environment jsdom */
// A save that is refused or lost leaves the form open. React empties such a form on its own, so the second press would send
// something the customer never entered (an unticked "News and offers" ticks itself again and is saved as on).
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"

const sent: Array<Array<[string, string]>> = []
const REFUSED = { state: "error", success: false, ok: false, error: "Not accepted.", message: "Not accepted." }
let answer: Record<string, unknown> = REFUSED
const refuse = async (_state: unknown, form: FormData) => {
  sent.push(entries(form))
  return answer
}
jest.mock("@lib/data/orders", () => ({ createTransferRequest: async () => ({ success: true, order: { id: "order_test" } }) }))
jest.mock("@lib/data/customer", () => {
  const action = (s: unknown, f: FormData) => refuse(s, f)
  return {
    login: action, signup: action, requestAccountClaim: action, resetCustomerPassword: action, addCustomerAddress: action, updateCustomerAddress: action,
    updateCustomer: async (body: Record<string, string>) => {
      sent.push(Object.entries(body))
      return { ok: false, message: "Not accepted." }
    },
  }
})
jest.mock("@lib/data/email-preferences", () => ({ saveEmailPreferences: (s: unknown, f: FormData) => refuse(s, f) }))
jest.mock("@lib/data/friends-read", () => ({ friendsRead: async () => ({ status: "off" }) }))
jest.mock("@lib/data/friends", () => ({ visitFriend: async () => null, bindFriend: async () => true, acceptsInvites: async () => false }))
jest.mock("@lib/data/affiliate", () => ({ applyToAffiliate: (s: unknown, f: FormData) => refuse(s, f) }))
jest.mock("@lib/data/review-actions", () => ({
  submitReview: (s: unknown, f: FormData) => refuse(s, f),
  getReviewEligibility: async () => ({ signedIn: true, eligible: true, displayName: "Ana D." }),
}))
jest.mock("@lib/tracking/track", () => ({ track: () => undefined }))
jest.mock("next/navigation", () => ({ unstable_rethrow: () => undefined, useParams: () => ({ countryCode: "us" }), useRouter: () => ({ refresh() {}, push() {} }) }))
jest.mock("@modules/common/components/localized-client-link", () => function LinkMock({ children }: { children: React.ReactNode }) { return <a href="#">{children}</a> })
jest.mock("@modules/account/components/social-buttons", () => () => null)
jest.mock("@modules/account/templates/login-template", () => ({ LOGIN_VIEW: { SIGN_IN: "sign-in", REGISTER: "register", CLAIM: "claim" } }))
jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
jest.mock("../components/address-card/address-modal-title", () => () => null)
jest.mock("@modules/common/components/modal", () => {
  const Part = ({ children }: { children: React.ReactNode }) => <div>{children}</div>
  return Object.assign(({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) => (isOpen ? <div>{children}</div> : null), { Title: Part, Body: Part, Footer: Part, Description: Part })
})

import AddAddress from "../components/address-card/add-address"
import EditAddress from "../components/address-card/edit-address-modal"
import ClaimAccount from "../components/claim-account"
import EmailPreferencesForm from "../components/email-preferences"
import Login from "../components/login"
import TransferRequestForm from "../components/transfer-request-form"
import { renderAccountLink } from "../../../../../backend/src/modules/email/templates/account-link"
import ProfileBillingAddress from "../components/profile-billing-address"
import ProfileEmail from "../components/profile-email"
import ProfileName from "../components/profile-name"
import ProfilePhone from "../components/profile-phone"
import Register from "../components/register"
import ResetPassword from "../components/reset-password"
import ApplyForm from "@modules/affiliate/apply-form"
import ReviewForm from "@modules/reviews/review-form"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  sent.length = 0
  answer = REFUSED
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const entries = (form: FormData) => Array.from(form.entries()).map(([k, v]): [string, string] => [k, String(v)])
const social = { providers: { google: false, apple: false }, countryCode: "us" } as never
const region = { id: "reg_us", countries: [{ iso_2: "us", display_name: "United States" }, { iso_2: "ca", display_name: "Canada" }] } as never
const address = { id: "addr_1", first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "Apt 4", postal_code: "90001", city: "Los Angeles", country_code: "us", province: "CA", phone: "2135550123", company: "", is_default_billing: true }
const customer = { id: "cus_1", email: "ana@example.com", first_name: "Ana", last_name: "Diaz", phone: "2135550123", addresses: [address] } as never
const view = () => undefined

const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })
const show = async (form: React.ReactElement, open: string) => {
  await act(async () => { root.render(form) })
  await wait()
  if (open) await act(async () => { (host.querySelector(`[data-testid="${open}"]`) as HTMLElement).click() })
  return host.querySelector("form")!
}
it("points an expired claim email to the sign-in action that opens account recovery", async () => {
  const setView = jest.fn()
  await show(<Login setCurrentView={setView} social={social} />, "")
  const claim = host.querySelector<HTMLButtonElement>('[data-testid="claim-account-button"]')!
  expect(claim.textContent).toBe("Forgot password?")
  await act(async () => claim.click())
  expect(setView).toHaveBeenCalledWith("claim")
  const mail = renderAccountLink(
    { kind: "claim", audience: "customer", firstName: null, resetUrl: "https://example.com/reset", expiresInMinutes: 15 },
    { storefrontUrl: "https://example.com", complianceFooter: "", supportEmail: null }
  )
  for (const body of [mail.text, mail.html]) {
    expect(body).toContain(claim.textContent!)
    expect(body).not.toMatch(/sign-in page with .*Claim your account/)
  }
})

it("confirms a transfer request without promising email delivery", async () => {
  const form = await show(<TransferRequestForm />, "")
  await act(async () => form.requestSubmit())
  const confirmation = host.querySelector('[aria-label="Dismiss transfer confirmation"]')!.parentElement!
  expect(confirmation.textContent).toBe("Transfer requested")
})

const change = (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
}
/** Puts something other than the first state in every field. */
const fill = (form: HTMLFormElement) => act(async () => {
  for (const el of Array.from(form.elements) as HTMLInputElement[]) {
    if (el.type === "hidden" || el.tagName === "BUTTON" || !el.name) continue
    if (el.type === "checkbox") el.click()
    else if (el.type === "radio") { if (el.value === "4") el.click() }
    else if (el.tagName === "SELECT") change(el, (el as unknown as HTMLSelectElement).options[(el as unknown as HTMLSelectElement).options.length - 1].value)
    else change(el, el.type === "email" ? "new@example.com" : `new ${el.name} 123`)
  }
})
const submit = async (form: HTMLFormElement) => {
  await act(async () => { form.requestSubmit() })
  await wait()
}

/** What it is, the form, and the button that opens it. */
const FORMS: Array<[string, React.ReactElement, string]> = [
  ["sign in", <Login key="f" setCurrentView={view} social={social} />, ""],
  ["create account", <Register key="f" setCurrentView={view} social={social} />, ""],
  ["claim account", <ClaimAccount key="f" setCurrentView={view} />, ""],
  ["set a password", <ResetPassword key="f" token="t" email="ana@example.com" />, ""],
  ["add an address", <AddAddress key="f" region={region} addresses={[]} />, "add-address-button"],
  ["edit an address", <EditAddress key="f" region={region} address={address as never} />, "address-edit-button"],
  ["profile name", <ProfileName key="f" customer={customer} />, "edit-button"],
  ["profile phone", <ProfilePhone key="f" customer={customer} />, "edit-button"],
  ["profile billing address", <ProfileBillingAddress key="f" customer={customer} regions={[region]} />, "edit-button"],
  ["email preferences", <EmailPreferencesForm key="f" initial={{ marketing: "confirmed", cart_reminders: true, stock_alerts: true, reorder_reminders: true, unsubscribed: false } as never} />, ""],
  ["affiliate application", <ApplyForm key="f" />, ""],
  ["product review", <ReviewForm key="f" productId="prod_1" productName="Gelato" />, "write-review"],
]

it.each(FORMS)("%s: a refused save keeps every entry, and the next press sends the same", async (_name, element, open) => {
  const form = await show(element, open)
  const before = entries(new FormData(form))
  await fill(form)
  const entered = entries(new FormData(form))
  expect(entered).not.toEqual(before)

  await submit(form)
  expect(sent).toHaveLength(1)
  expect(host.textContent).toContain("Not accepted.")
  expect(entries(new FormData(form))).toEqual(entered)

  await submit(form)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual(sent[0])
})

it("Cancel still puts the saved name back, also after a refused save", async () => {
  const form = await show(<ProfileName customer={customer} />, "edit-button")
  const name = () => (form.elements.namedItem("first_name") as HTMLInputElement).value
  await fill(form)
  await submit(form)
  expect(name()).toBe("new first_name 123")
  await act(async () => { (host.querySelector('[data-testid="edit-button"]') as HTMLElement).click() })
  expect(name()).toBe("Ana")
})

it("email preferences: a refused second save keeps the opt-out the first save stored", async () => {
  const initial = { marketing: "confirmed", cart_reminders: true, stock_alerts: true, reorder_reminders: true, unsubscribed: false }
  const form = () => host.querySelector("form")!
  const box = (name: string) => form().elements.namedItem(name) as HTMLInputElement
  await show(<EmailPreferencesForm initial={initial as never} />, "")
  expect(box("stock_alerts").closest("label")?.textContent).toContain("Email me when it's back")
  await act(async () => { box("marketing").click(); box("stock_alerts").click() })
  answer = { ok: true, message: "Saved.", preferences: { ...initial, marketing: "none", stock_alerts: false } }
  await submit(form())
  expect(host.textContent).toContain("Off. We do not send you marketing email.")

  await act(async () => { box("cart_reminders").click() })
  answer = REFUSED
  await submit(form())
  expect(host.textContent).toContain("Off. We do not send you marketing email.")
  await submit(form())
  expect(sent[2]).toEqual([["was_marketing", "none"]])
})

it("a first billing address always has a country, also after Cancel", async () => {
  const form = await show(<ProfileBillingAddress customer={{ ...(customer as object), addresses: [] } as never} regions={[region]} />, "edit-button")
  const country = form.elements.namedItem("country_code") as HTMLSelectElement
  expect(country.value).toBe("us")
  for (const _ of ["Cancel", "Edit"]) await act(async () => { (host.querySelector('[data-testid="edit-button"]') as HTMLElement).click() })
  expect(country.value).toBe("us")
  expect(Array.from(country.options).filter((o) => !o.disabled).map((o) => o.value)).toEqual(["us", "ca"])
})

it.each([["sign in", <Login key="f" setCurrentView={view} social={social} />], ["create account", <Register key="f" setCurrentView={view} social={social} />]])(
  "%s: the password goes when verification is required, the email stays", async (_name, element) => {
    const form = await show(element as React.ReactElement, "")
    await fill(form)
    answer = { state: "verification_required", email: "new@example.com" }
    await submit(form)
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value
    expect(host.textContent).toContain(`Check ${answer.email} for a verification link.`)
    expect(value("password")).toBe("")
    expect(value("email")).toBe("new@example.com")
  })

it("the sign-in form says which page asked for it, so the shopper can go back there", async () => {
  const form = await show(<Login setCurrentView={view} social={social} from="/us/checkout" />, "")
  await fill(form)
  await submit(form)
  expect(sent[0]).toContainEqual(["return_to", "/us/checkout"])
})

it("shows the account email without offering an edit that could not be saved", async () => {
  await act(async () => { root.render(<ProfileEmail customer={customer} />) })
  expect(host.querySelector('[data-testid="current-info"]')?.textContent).toBe("ana@example.com")
  expect(host.querySelector("button, input, form")).toBeNull()
})

it("shows only recorded profile values when the name or phone is incomplete", () => {
  const customer = { first_name: "A", last_name: null, phone: null } as never
  act(() => root.render(<><ProfileName customer={customer} /><ProfilePhone customer={customer} /></>))
  const values = Array.from(host.querySelectorAll('[data-testid="current-info"]'), (el) => el.textContent)
  expect(values).toEqual(["A", "Not added"])
})
