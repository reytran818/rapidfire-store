/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import CartTipSlot, { REACH_RECHECK_MS, resetCartTipMemory } from "../index"
import { getCartTip } from "@lib/data/cart-tip"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const add = jest.fn(async () => {})
let bag: unknown = { busy: false, add }
jest.mock("@lib/context/bag-context", () => ({ useOptionalBag: () => bag }))
jest.mock("@lib/data/cart-tip", () => ({ getCartTip: jest.fn() }))

const tip = {
  variant_id: "v9", product_id: "p9", title: "Mint tin", size_label: "1 unit", thumbnail: null, price_cents: 1200,
  shipping_from_cents: 1299, shipping_to_cents: 399, total_change_cents: 300, total_now_cents: 10299, total_after_cents: 10599, lines_key: "v1:1",
}
const cart = { id: "cart_1", total: 102.99, items: [{ variant_id: "v1", quantity: 1 }] }
// The same cart after one more unit: another key and total.
const cart2 = { id: "cart_1", total: 115.98, items: [{ variant_id: "v1", quantity: 2 }] }
const answer = (t: typeof tip | null, reach: number | null) => ({ tip: t, reach })
const pending = () => host.querySelector('[data-testid="cart-tip-pending"]')

let host: HTMLDivElement
let root: Root

describe("CartTipSlot", () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.mocked(getCartTip).mockReset()
    resetCartTipMemory()
    bag = { busy: false, add }
    add.mockClear()
    window.sessionStorage.clear()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    jest.useRealTimers()
  })
  const show = async (c: typeof cart, gap?: number | null) => {
    await act(async () => root.render(<CartTipSlot cart={c} gapCents={gap} />))
  }
  const wait = async (ms = 400) => {
    await act(async () => { jest.advanceTimersByTime(ms) })
  }

  it("holds nothing before the first answer, then shows the sentence and adds one on press", async () => {
    jest.mocked(getCartTip).mockResolvedValue(answer(tip, 1200))
    await show(cart, 500)
    expect(pending()).toBeNull()
    expect(host.textContent).toBe("")
    await wait()
    expect(host.textContent).toContain("Add for $12.")
    expect(host.textContent).toContain("Your total goes up $3.")
    await act(async () => { host.querySelector("button")!.click() })
    expect(add).toHaveBeenCalledWith("v9", 1, expect.objectContaining({ title: "Mint tin" }))
  })

  it("a tip that appears for the first time opens softly, and at once where nothing was held", async () => {
    jest.mocked(getCartTip).mockResolvedValue(answer(tip, 1200))
    await show(cart, 500)
    await wait(360)
    const open = host.querySelector('[data-testid="cart-tip-open"]')!
    expect(open.className).toContain("transition-[grid-template-rows]")
    expect(open.className).toContain("motion-reduce:transition-none")
  })

  it("keeps the slot at the same height without old numbers or a live button while a new answer is on its way", async () => {
    jest.mocked(getCartTip).mockResolvedValueOnce(answer(tip, 1200))
    await show(cart, 500)
    await wait()
    expect(host.textContent).toContain("Add for $12.")
    jest.mocked(getCartTip).mockReturnValue(new Promise(() => {}))
    await show(cart2, 400)
    expect(pending()).not.toBeNull()
    expect(host.textContent).toBe("")
    expect(host.querySelector("button")).toBeNull()
    await wait()
    expect(pending()).not.toBeNull() // still on its way: the reservation stays until the answer or the transport's 8 s limit
  })

  it("the held slot is as tall as the tip it replaces, also where the sentence wraps (found in a browser pass)", async () => {
    // jsdom has no layout: the tip reports the height it had on screen (a phone wraps the sentence to several lines).
    const spy = jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === "cart-tip" ? 141 : 0
    })
    try {
      jest.mocked(getCartTip).mockResolvedValueOnce(answer(tip, 1200))
      await show(cart, 500)
      await wait()
      expect(host.textContent).toContain("Add for $12.")
      jest.mocked(getCartTip).mockReturnValue(new Promise(() => {}))
      await show(cart2, 400)
      expect((pending() as HTMLElement).style.minHeight).toBe("141px")
    } finally {
      spy.mockRestore()
    }
  })

  it("holds no slot after an answer without a tip, even near a tier", async () => {
    jest.mocked(getCartTip).mockResolvedValueOnce(answer(null, 1200))
    await show(cart, 500)
    await wait()
    jest.mocked(getCartTip).mockReturnValue(new Promise(() => {}))
    await show(cart2, 400)
    expect(pending()).toBeNull()
  })

  it("holds no slot when the gap is beyond the reach", async () => {
    jest.mocked(getCartTip).mockResolvedValueOnce(answer(tip, 1200))
    await show(cart, 500)
    await wait()
    jest.mocked(getCartTip).mockReturnValue(new Promise(() => {}))
    await show(cart2, 5000)
    expect(pending()).toBeNull()
  })

  it("does not ask while the remembered reach says no tip is possible, and asks again after a minute", async () => {
    jest.mocked(getCartTip).mockResolvedValue(answer(null, 0))
    await show(cart, 5000)
    await wait()
    expect(getCartTip).toHaveBeenCalledTimes(1)
    await show(cart2, 5000)
    await wait()
    expect(getCartTip).toHaveBeenCalledTimes(1)
    await wait(REACH_RECHECK_MS)
    await show({ ...cart2, total: 128.97, items: [{ variant_id: "v1", quantity: 3 }] }, 5000)
    await wait()
    expect(getCartTip).toHaveBeenCalledTimes(2)
  })

  it("asks while the gap is within the remembered reach, and always before anything is known", async () => {
    jest.mocked(getCartTip).mockResolvedValue(answer(null, 1200))
    await show(cart, 5000)
    await wait()
    await show(cart2, 800)
    await wait()
    expect(getCartTip).toHaveBeenCalledTimes(2)
  })

  it("an unknown reach (a failed read) never stops the next question", async () => {
    jest.mocked(getCartTip).mockResolvedValue(answer(null, null))
    await show(cart, 5000)
    await wait()
    await show(cart2, 5000)
    await wait()
    expect(getCartTip).toHaveBeenCalledTimes(2)
  })

  it("a stale quote is never pressable: another total shows nothing", async () => {
    jest.mocked(getCartTip).mockResolvedValue(answer({ ...tip, total_now_cents: 9999 }, 1200))
    await show(cart, 500)
    await wait()
    expect(host.textContent).toBe("")
    expect(host.querySelector("button")).toBeNull()
  })

  it("can be dismissed for the rest of the visit", async () => {
    jest.mocked(getCartTip).mockResolvedValue(answer(tip, 1200))
    await show(cart, 500)
    await wait()
    const dismiss = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "No thanks")!
    await act(async () => dismiss.click())
    expect(host.textContent).toBe("")
    expect(window.sessionStorage.getItem("rf-cart-tip-dismissed:cart_1")).toBe("1")
  })

  it("a quote is not pressable while the bag has a change the server has not answered yet (found in a browser pass)", async () => {
    // The bag shows a new quantity at once, but the cart the quote belongs to only changes when the server answers.
    jest.mocked(getCartTip).mockResolvedValue(answer(tip, 1200))
    await show(cart, 500)
    await wait()
    expect(host.textContent).toContain("Add for $12.")
    bag = { busy: true, totalsSettled: false, add }
    await show(cart, 500)
    expect(host.querySelector("button")).toBeNull()
    expect(host.textContent).toBe("")
    expect(pending()).not.toBeNull()
    // When the bag settles on the very same cart the quote is true again.
    bag = { busy: false, totalsSettled: true, add }
    await show(cart, 500)
    expect(host.textContent).toContain("Add for $12.")
  })

  it("holds no slot for an unsettled bag that never showed a tip", async () => {
    bag = { busy: true, totalsSettled: false, add }
    await show(cart, 500)
    expect(pending()).toBeNull()
    expect(host.textContent).toBe("")
  })

  it("renders nothing without a bag or while the bag is saving", async () => {
    bag = null
    await show(cart)
    await wait()
    expect(host.textContent).toBe("")
    expect(getCartTip).not.toHaveBeenCalled()
  })
})
