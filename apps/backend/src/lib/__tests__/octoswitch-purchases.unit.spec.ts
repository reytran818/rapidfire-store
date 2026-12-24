import { isCompletablePurchase } from "../octoswitch-purchases"

describe("isCompletablePurchase", () => {
  it("accepts pending and prepared purchases", () => {
    expect(isCompletablePurchase({ state: "pending", facts: {} })).toBe(true)
    expect(isCompletablePurchase({ state: "prepared" })).toBe(true)
  })

  it("never touches retired, completed, cancelled or unknown states", () => {
    for (const state of [
      "retired",
      "completed",
      "canceled",
      "cancelled",
      "failed",
      "released",
      "",
      undefined,
      null,
    ]) {
      expect(isCompletablePurchase({ state })).toBe(false)
    }
  })

  it("skips managed (reseller channel) purchases", () => {
    expect(
      isCompletablePurchase({ state: "pending", facts: { managed: true } })
    ).toBe(false)
  })
})
