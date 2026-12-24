/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"

import { useReorder } from "../use-reorder"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const show = jest.fn()
jest.mock("@lib/context/toast-context", () => ({ useToast: () => ({ show }) }))
jest.mock("@lib/context/bag-context", () => ({ useBag: () => ({ openBag: jest.fn() }) }))
jest.mock("@lib/motion/tokens", () => ({ haptic: jest.fn() }))
jest.mock("@lib/bag/queue", () => ({ track: (fn: unknown) => fn }))
jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "http://127.0.0.1:12120" }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("@lib/data/cookies", () => ({
  getAuthHeaders: async () => ({ authorization: "Bearer t" }),
  getCartId: async () => "cart_1",
  setCartId: jest.fn(),
  getCacheTag: async () => "carts",
}))
jest.mock("../../data/cookies", () => ({
  getAuthHeaders: async () => ({ authorization: "Bearer t" }),
  getCartId: async () => "cart_1",
  setCartId: jest.fn(),
  getCacheTag: async () => "carts",
}))

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
  show.mockClear()
})

let run: (id: string) => Promise<void>
function Probe() {
  run = useReorder().reorder
  return null
}

async function shopperSees(status: number, body: unknown) {
  const fetchMock = jest.fn(async () => ({
    ok: false,
    status,
    json: async () => (typeof body === "string" ? JSON.parse(body) : body),
  }))
  global.fetch = fetchMock as never
  const root = createRoot(document.createElement("div"))
  act(() => root.render(<Probe />))
  await act(async () => { await run("order_1") })
  act(() => root.unmount())
  expect(show).toHaveBeenCalledTimes(1)
  return { message: show.mock.calls[0][0].message as string, calls: fetchMock.mock.calls.length }
}

const FIXED = "That order can't be reordered."

it("shows the locked-cart reason", async () => {
  const r = await shopperSees(400, { code: "reorder_refused", type: "not_allowed", message: "Your crypto payment is being confirmed; changes are locked." })
  expect(r).toEqual({ message: "Your crypto payment is being confirmed; changes are locked.", calls: 1 })
})
it("shows the cancelled-order reason", async () => {
  const r = await shopperSees(400, { code: "reorder_refused", type: "not_allowed", message: "This order was cancelled before payment and cannot be reordered" })
  expect(r).toEqual({ message: "This order was cancelled before payment and cannot be reordered", calls: 1 })
})
it("hides Medusa's publishable-key not_allowed text", async () => {
  expect(await shopperSees(400, { type: "not_allowed", message: "Publishable API key required in the request header: x-publishable-api-key. You can manage your keys in settings in the dashboard." })).toEqual({ message: FIXED, calls: 1 })
})
it("uses the fixed text for a tagged refusal with an empty message", async () => {
  expect(await shopperSees(400, { code: "reorder_refused", type: "not_allowed", message: "" })).toEqual({ message: FIXED, calls: 1 })
})
it("hides an invalid_data 400", async () => {
  expect(await shopperSees(400, { type: "invalid_data", message: "cart_id is not valid" })).toEqual({ message: FIXED, calls: 1 })
})
it("hides a 400 without a type", async () => {
  expect(await shopperSees(400, { message: "No store region is configured" })).toEqual({ message: FIXED, calls: 1 })
})
it("hides an unreadable 400", async () => {
  expect(await shopperSees(400, "<html>")).toEqual({ message: FIXED, calls: 1 })
})
it("keeps the 404 text and its single retry", async () => {
  expect(await shopperSees(404, { message: "Order not found" })).toEqual({ message: "Order not found", calls: 2 })
})
it("uses the fallback for a 500", async () => {
  expect(await shopperSees(500, { message: "boom" })).toEqual({ message: "Could not reorder", calls: 1 })
})
