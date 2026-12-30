import { tipSizeLabel } from "../cart-tip-label"
import { tipLabel } from "../cart-tip"

describe("tipSizeLabel: the catalog's rule, denomination first", () => {
  it("prefers the denomination over an unhelpful title", () => {
    expect(tipSizeLabel({ title: "Default variant", denomination: 1, unit: "units" })).toBe("1 unit")
    expect(tipSizeLabel({ title: "Default variant", denomination: "3", unit: "units" })).toBe("3 units")
    expect(tipSizeLabel({ title: "x", denomination: 0.125, unit: "oz" })).toBe("3.5 g")
    expect(tipSizeLabel({ title: "x", denomination: 1, unit: "oz" })).toBe("1 oz")
    expect(tipSizeLabel({ title: "1oz" })).toBe("1 oz")
  })
  it("falls back to the parsed title and then to the title as it is", () => {
    expect(tipSizeLabel({ title: "3 units", unit: "units" })).toBe("3 units")
    expect(tipSizeLabel({ title: "0.125oz" })).toBe("3.5 g")
    expect(tipSizeLabel({ title: "Default variant" })).toBe("Default variant")
  })
})

describe("tipLabel compares whole words", () => {
  it("does not treat 'Pack of 11 units' as holding '1 unit'", () => {
    expect(tipLabel("Pack of 11 units", "1 unit")).toBe("Pack of 11 units · 1 unit")
  })
  it("does hold a whole-word repeat", () => {
    expect(tipLabel("Starter kit battery · 1 unit", "1 unit")).toBe("Starter kit battery · 1 unit")
    expect(tipLabel("Starter kit battery", "1 unit")).toBe("Starter kit battery · 1 unit")
  })
})
