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

let mockLeft: object | null = null
jest.mock("../../data/paid-cart", () => ({ leavePaidCart: async () => mockLeft }))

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
    ok: status >= 200 && status < 300,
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

it("does not diagnose a failed cart write as a stock problem", async () => {
  const result = await shopperSees(200, {
    cart_id: "cart_1", cart_created: false, added: [], adjusted: [],
    skipped: [{ reason: "could_not_add", quantity: 1 }],
  })
  expect(result.message).toBe("We couldn’t add those items. Check your cart before trying again.")
})

it("does not call a skipped write unavailable alongside a successful addition", async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({
    cart_id: "cart_1", added: [{ quantity: 1 }], adjusted: [], skipped: [{ reason: "could_not_add" }],
  }) })) as never
  const root = createRoot(document.createElement("div"))
  act(() => root.render(<Probe />))
  await act(async () => { await run("order_1") })
  act(() => root.unmount())
  expect(show.mock.calls.map(([toast]) => toast.message)).toEqual([
    "Added 1 item to your cart", "1 item couldn’t be added. Check your cart before trying again.",
  ])
})

const FIXED = "That order can’t be reordered."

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
it("says what became of the cart before also when the order was refused", async () => {
  mockLeft = { moved: true, notice: "Your earlier cart is paid and ordered." }
  global.fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({ message: "Order not found" }) })) as never
  const root = createRoot(document.createElement("div"))
  try {
    act(() => root.render(<Probe />))
    await act(async () => { await run("order_1") })
    expect(show.mock.calls.map(([toast]) => toast.message)).toEqual(["Your earlier cart is paid and ordered.", "Order not found"])
  } finally {
    act(() => root.unmount())
    mockLeft = null
  }
})
it("uses the fallback for a 500", async () => {
  expect(await shopperSees(500, { message: "boom" })).toEqual({ message: "We couldn’t confirm the change. Check your cart before adding again.", calls: 1 })
})

// The cart that was there before was paid at Main Store, and this is the only place that says so.
it.each([["", ["Added 2 items to your cart"]], [", also to somebody who went on to another page", []]])("tells what happened to the cart before, beside what was added%s", async (left, more) => {
  mockLeft = { moved: true, notice: "Your earlier cart is paid and ordered." }
  const answers = [{ ok: false, status: 404, json: async () => ({ message: "Cart not found" }) }, { ok: true, json: async () => ({ cart_id: "cart_2", added: [{ quantity: 2 }], skipped: [], adjusted: [] }) }]
  let go!: () => void
  const gate = new Promise<void>((resolve) => { go = resolve })
  global.fetch = jest.fn(async () => { await gate; return answers.shift() }) as never
  const root = createRoot(document.createElement("div"))
  try {
    act(() => root.render(<Probe />))
    let done!: Promise<void>
    act(() => { done = run("order_1") })
    if (left) act(() => root.render(null))
    await act(async () => { go(); await done })
    expect(show.mock.calls.map(([toast]) => toast.message)).toEqual(["Your earlier cart is paid and ordered.", ...more])
  } finally {
    act(() => root.unmount())
    mockLeft = null
  }
})
