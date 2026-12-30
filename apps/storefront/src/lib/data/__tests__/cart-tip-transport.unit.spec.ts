import * as fs from "fs"
import * as path from "path"

import { CART_TIP_TIMEOUT_MS, getCartTip } from "../cart-tip"

describe("cart tip transport", () => {
  it("is not a server action and asks the route handler", async () => {
    const source = fs.readFileSync(path.join(__dirname, "../cart-tip.ts"), "utf8")
    expect(source).not.toMatch(/["']use server["']/)
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ tip: { variant_id: "v" }, reach_cents: 1200 }) })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock
    await expect(getCartTip("cart_1")).resolves.toEqual({ tip: { variant_id: "v" }, reach: 1200 })
    expect(fetchMock.mock.calls[0][0]).toBe("/api/cart-tip?cartId=cart_1")
    fetchMock.mockRejectedValueOnce(new Error("x"))
    await expect(getCartTip("cart_1")).resolves.toEqual({ tip: null, reach: null })
  })

  it("gives up on a read that never answers, so a reserved slot is never held for ever", async () => {
    jest.useFakeTimers()
    try {
      ;(globalThis as unknown as { fetch: unknown }).fetch = jest.fn((_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))))
      const pending = getCartTip("cart_1")
      jest.advanceTimersByTime(CART_TIP_TIMEOUT_MS + 1)
      await expect(pending).resolves.toEqual({ tip: null, reach: null })
    } finally {
      jest.useRealTimers()
    }
  })
})
