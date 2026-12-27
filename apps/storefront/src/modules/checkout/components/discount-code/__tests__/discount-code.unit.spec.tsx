/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { applyPromotions } from "@lib/bag/actions"
import { track } from "@lib/tracking/track"
import DiscountCode from ".."

jest.mock("@lib/bag/actions", () => ({ applyPromotions: jest.fn() }))
jest.mock("@lib/tracking/track", () => ({ track: jest.fn() }))
jest.mock("@modules/design", () => ({ CheckDraw: () => null }))

let host: HTMLDivElement
let root: Root
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const field = () => host.querySelector<HTMLInputElement>('[name="code"]')!
const cart = { id: "cart_1", currency_code: "usd", promotions: [{ id: "promo_1", code: "FIRE20", is_automatic: false }] } as never

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  jest.clearAllMocks()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => root.render(<DiscountCode cart={cart} alwaysOpen />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

type Answer = Awaited<ReturnType<typeof applyPromotions>> | Error
const reply = (answer: Answer) =>
  answer instanceof Error ? jest.mocked(applyPromotions).mockRejectedValue(answer) : jest.mocked(applyPromotions).mockResolvedValue(answer)
const enter = async (code: string, answer: Answer) => {
  reply(answer)
  field().value = code
  await act(async () => host.querySelector("form")!.requestSubmit())
}

it("adds a code to those on the cart and empties the field", async () => {
  await enter(" shipfree ", { ok: true, data: ["FIRE20", "SHIPFREE"] })
  expect(applyPromotions).toHaveBeenCalledWith(["FIRE20", "shipfree"])
  expect(field().value).toBe("")
  expect(byId("discount-error-message")).toBeNull()
  expect(track).toHaveBeenCalledWith({ type: "promo_code", ok: true })
})

it("says so when a code is real but changes nothing on this cart, and keeps it in the field", async () => {
  await enter("SHIPFREE", { ok: true, data: ["FIRE20"] })
  expect(byId("discount-error-message")!.textContent).toContain("That code doesn’t apply to this cart. Check the offer details.")
  expect(field().value).toBe("SHIPFREE")
  expect(track).toHaveBeenCalledWith({ type: "promo_code", ok: false })
})

it("keeps a code that was refused or lost, so it can be corrected", async () => {
  await enter("SHIPFRE", { ok: false, message: "The promotion code SHIPFRE is invalid" })
  expect(byId("discount-error-message")!.textContent).toContain("The promotion code SHIPFRE is invalid")
  expect(field().value).toBe("SHIPFRE")
  await enter("SHIPFREE", new Error("offline"))
  expect(byId("discount-error-message")!.textContent).toContain("We could not apply that code. Please try again.")
  expect(field().value).toBe("SHIPFREE")
})

it.each<[string, Answer, string]>([
  ["was refused", { ok: false, message: "This cart is being paid." }, "This cart is being paid."],
  ["got no answer", new Error("offline"), "We could not remove that code. Please try again."],
])("says why a code is still there when taking it away %s, although the field is closed", async (_name, answer, text) => {
  await act(async () => root.render(<DiscountCode cart={cart} />))
  expect(field()).toBeNull()
  reply(answer)
  await act(async () => byId("remove-discount-button")!.click())
  expect(applyPromotions).toHaveBeenCalledWith([])
  expect(byId("discount-error-message")!.textContent).toContain(text)
})
