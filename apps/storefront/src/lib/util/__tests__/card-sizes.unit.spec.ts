import { coverSizes, RAIL_IMAGE_SIZES } from "../catalog-image-sizes"
import { defaultSizeId, splitPrice } from "../card-sizes"

const v = (id: string, popular: boolean, purchasable: boolean) => ({ id, popular, purchasable })

describe("defaultSizeId", () => {
  it("chooses the popular size when it can be bought", () => {
    expect(defaultSizeId([v("a", false, true), v("b", true, true)])).toBe("b")
  })
  it("skips a sold-out popular size for the first size that can be bought", () => {
    expect(defaultSizeId([v("a", false, false), v("b", true, false), v("c", false, true)])).toBe("c")
  })
  it("falls back to the first size when nothing can be bought, and to null with no sizes", () => {
    expect(defaultSizeId([v("a", false, false), v("b", false, false)])).toBe("a")
    expect(defaultSizeId([])).toBeNull()
  })
})

describe("splitPrice", () => {
  it("splits the currency sign from the digits", () => {
    expect(splitPrice("$33")).toEqual({ symbol: "$", amount: "33" })
    expect(splitPrice("$12.50")).toEqual({ symbol: "$", amount: "12.50" })
  })
  it("keeps a price with no sign whole", () => {
    expect(splitPrice("12")).toEqual({ symbol: "", amount: "12" })
  })
})

describe("coverSizes", () => {
  it("multiplies every length of a sizes list and keeps its conditions", () => {
    expect(coverSizes("(max-width: 575px) 192px, 216px", 1.5)).toBe("(max-width: 575px) calc(1.5 * 192px), calc(1.5 * 216px)")
    expect(coverSizes("(max-width: 575px) calc(50vw - 24px), 194px", 1.5)).toBe("(max-width: 575px) calc(1.5 * calc(50vw - 24px)), calc(1.5 * 194px)")
  })
  it("uses 1.25 by default", () => {
    expect(coverSizes("216px")).toBe("calc(1.25 * 216px)")
  })
  it("the rail list matches the tile widths in globals.css", () => {
    expect(RAIL_IMAGE_SIZES).toBe("(max-width: 575px) 192px, (max-width: 767px) 200px, 216px")
  })
})
