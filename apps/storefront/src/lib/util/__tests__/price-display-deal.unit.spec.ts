import { hasDeal } from "../price-display"

describe("hasDeal", () => {
  it("is true when a purchasable size is discounted", () => {
    expect(hasDeal([{ purchasable: true, originalPrice: 30 }])).toBe(true)
  })

  it("is false when the only discounted size is sold out beside an in-stock full-price size", () => {
    expect(
      hasDeal([
        { purchasable: false, originalPrice: 30 },
        { purchasable: true, originalPrice: null },
      ])
    ).toBe(false)
  })

  it("is false with no discounted size", () => {
    expect(hasDeal([{ purchasable: true, originalPrice: null }])).toBe(false)
  })
})
