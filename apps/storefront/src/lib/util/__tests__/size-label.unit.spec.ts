import { formatSize, sizeLabel } from "../size-label"

it("says a whole ounce as '1 oz', never a bare 'Oz' that reads like '0z'", () => {
  expect(formatSize(1, "oz")).toBe("1 oz")
  expect(sizeLabel({ title: "1oz", denomination: 1, unit: "oz" })).toBe("1 oz")
  expect(sizeLabel({ title: "1oz" })).toBe("1 oz")
  expect(formatSize(2, "oz")).toBe("2 oz")
  expect(formatSize(0.125, "oz")).toBe("3.5 g")
  expect(formatSize(3, "units")).toBe("3 units")
})
