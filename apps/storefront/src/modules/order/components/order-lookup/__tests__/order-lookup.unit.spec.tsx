/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"

import { lookUpOrder } from "@lib/data/order-lookup"
import { LOOKUP_UNAVAILABLE, lookupErrors, stageView, type FoundOrder } from "@lib/util/order-lookup"
import OrderLookup from "../index"

const mockFetch = jest.fn()
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: (...args: unknown[]) => mockFetch(...args) } } }))
jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
jest.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "us" }), unstable_rethrow: jest.fn() }))
function mockLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <a href={href}>{children}</a>
}
jest.mock("@modules/common/components/localized-client-link", () => ({ __esModule: true, default: mockLink }))
jest.mock("@modules/common/components/localized-client-link/outer", () => ({ __esModule: true, default: mockLink }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const found: FoundOrder = {
  number: "1042",
  placed_at: "2026-12-25T18:00:00.000Z",
  stage: "shipped",
  tracking: [{ number: "1Z999AA10123456784", url: "https://www.ups.com/track?tracknum=1Z999AA10123456784", carrier: "ups" }],
}
const form = (order_number: string, email: string) => {
  const data = new FormData()
  data.set("order_number", order_number)
  data.set("email", email)
  return data
}
const refuse = (status?: number) => mockFetch.mockRejectedValueOnce(Object.assign(new Error("internal text"), { status }))

let box: HTMLDivElement
let root: Root
const at = (id: string) => box.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const type = (id: string, value: string) => {
  const input = at(id) as HTMLInputElement
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}
const press = async (order_number: string, email: string) => {
  await act(async () => {
    type("lookup-number-input", order_number)
    type("lookup-email-input", email)
  })
  await act(async () => { box.querySelector("form")!.requestSubmit() })
}

beforeEach(async () => {
  mockFetch.mockReset()
  box = document.body.appendChild(document.createElement("div"))
  root = createRoot(box)
  await act(async () => root.render(<OrderLookup />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

describe("the two fields", () => {
  it("names the visible lookup action in the retry hint", () => {
    expect(at("order-lookup-button")?.textContent).toBe("Check status")
    expect(LOOKUP_UNAVAILABLE).toContain("Select Check status to try again.")
  })

  it.each([
    ["1042", "ana@example.com", []],
    ["#1042", "ana@example.com", []],
    ["00mq-lcyb-0a", "ana@example.com", []],
    ["", "ana@example.com", ["order_number"]],
    ["10 42", "ana@example.com", ["order_number"]],
    ["1042", "ana@example", ["email"]],
    ["", "", ["order_number", "email"]],
  ])("%j with %j", (order_number, email, wrong) => {
    expect(Object.keys(lookupErrors({ order_number, email }))).toEqual(wrong)
  })

  it("are checked before anything is sent, and the first wrong one takes the focus", async () => {
    await press("1042", "ana@example")
    expect(mockFetch).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(at("lookup-email-input"))
    expect(at("lookup-email-input")!.getAttribute("aria-invalid")).toBe("true")
    expect(box.textContent).toContain("Check your email address for typos")
  })

  it("lose their message one by one, as each is filled in, and have none before a press", async () => {
    const messages = () => Array.from(box.querySelectorAll('[data-testid="field-error"]'), (node) => node.textContent)
    await act(async () => type("lookup-number-input", "1"))
    expect(messages()).toEqual([])
    await press("", "")
    expect(messages()).toEqual(["Enter your order number.", "Enter the email address you ordered with."])
    await act(async () => type("lookup-number-input", "1042"))
    expect(messages()).toEqual(["Enter the email address you ordered with."])
  })

  it("lead from one to the next with the Enter key, and the last one asks", async () => {
    const [number, email] = [at("lookup-number-input")!, at("lookup-email-input")!]
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    await act(async () => { number.dispatchEvent(enter) })
    expect(enter.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(email)
    // What the keyboard of a phone writes on that key.
    expect([number, email].map((input) => input.getAttribute("enterkeyhint"))).toEqual(["next", "search"])
  })
})

describe("the server action", () => {
  it("sends the number and the email in the body, never in an address that ends up in a log", async () => {
    mockFetch.mockResolvedValueOnce({ order: found })
    expect(await lookUpOrder(null, form(" 1042 ", " ana@example.com "))).toEqual({ order: found })
    expect(mockFetch).toHaveBeenCalledWith("/store/order-lookup", {
      method: "POST", body: { order_number: "1042", email: "ana@example.com" }, cache: "no-store",
    })
  })

  it("checks the fields itself, for a press from before the page's script ran", async () => {
    expect(await lookUpOrder(null, form("", "ana@example.com"))).toEqual({ errors: { order_number: "Enter your order number." } })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it.each([
    [404, "No match. Check the number and the email you ordered with"],
    [429, "Order lookup paused after too many tries"],
    [400, LOOKUP_UNAVAILABLE],
    [500, LOOKUP_UNAVAILABLE],
    [undefined, LOOKUP_UNAVAILABLE],
  ])("answers a %s in words of our own", async (status, text) => {
    refuse(status)
    const state = (await lookUpOrder(null, form("1042", "ana@example.com"))) as { error: string }
    expect(state.error).toContain(text)
    expect(state.error).not.toContain("internal")
  })
})

describe("the answer", () => {
  it("names the order, says where it is and takes the focus", async () => {
    mockFetch.mockResolvedValueOnce({ order: found })
    await press("1042", "ana@example.com")
    const result = at("order-lookup-result")!
    expect(document.activeElement).toBe(result.querySelector("h2"))
    expect(result.textContent).toContain("Order 1042")
    expect(result.textContent).toContain("Placed Dec 25, 2026")
    expect(result.textContent).toContain("Your order is on its way.")
    expect(result.querySelector(`a[href="${found.tracking[0].url}"]`)).not.toBeNull()
    expect(result.querySelectorAll("li.original-step-complete")).toHaveLength(3)
  })

  it("keeps what was typed after a miss and shows no older answer beside a newer question", async () => {
    mockFetch.mockResolvedValueOnce({ order: found })
    await press("1042", "ana@example.com")
    let miss!: () => void
    mockFetch.mockReturnValueOnce(new Promise((_, reject) => { miss = () => reject(Object.assign(new Error("x"), { status: 404 })) }))
    await press("1043", "ana@example.com")
    expect(at("order-lookup-result")).toBeNull()
    await act(async () => miss())
    expect(at("order-lookup-result")).toBeNull()
    expect(at("order-lookup-error")!.textContent).toContain("No match.")
    expect((at("lookup-number-input") as HTMLInputElement).value).toBe("1043")
    expect((at("lookup-email-input") as HTMLInputElement).value).toBe("ana@example.com")
  })

  it("goes when the next question is stopped before it is sent", async () => {
    mockFetch.mockResolvedValueOnce({ order: found })
    await press("1042", "ana@example.com")
    expect(at("order-lookup-result")).not.toBeNull()
    await press("1043", "ana@example")
    expect(at("order-lookup-result")).toBeNull()
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})

describe("what each state says", () => {
  it.each([
    ["unpaid", /Waiting for payment\. Already paid\? Don’t pay again\. Otherwise, check your order email for payment instructions\./, 1],
    ["preparing", /preparing your order/, 2],
    ["refunded", /refunded your payment/, 0],
    ["partly_shipped", /^Part of your order/, 2],
    ["shipped", /on its way\. No tracking link available/, 3],
    ["delivered", /was delivered/, 4],
    ["canceled", /was canceled/, 0],
    ["past", /old site/, 0],
  ] as const)("%s", (stage, text, done) => {
    const view = stageView({ stage, tracking: [] })
    expect(view.text).toMatch(text)
    expect(view.steps.filter(([, reached]) => reached)).toHaveLength(done)
  })

  it("says no word about a missing link when there is one", () => {
    expect(stageView(found).text).toBe("Your order is on its way.")
  })
})
