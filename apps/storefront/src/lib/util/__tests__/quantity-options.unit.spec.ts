import { availableToLine, quantityOptions } from "../quantity-options"

describe("quantityOptions (cart line quantity select)", () => {
  it("lists 1 to the cap once, with no stray repeated 1", () => {
    expect(quantityOptions(10, 2)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it("keeps a current quantity above the cap selectable", () => {
    expect(quantityOptions(10, 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12])
  })

  it("never offers fewer than one option", () => {
    expect(quantityOptions(0, 1)).toEqual([1])
  })
})

it("shows only the current quantity when none remain", () => {
  expect(quantityOptions(0, 3)).toEqual([3])
})

it("subtracts other lines of the same size, including bundles", () => {
  const line = { id: "a", variant_id: "quarter", quantity: 2 }
  const lines = [line, { ...line, id: "b" }, { ...line, id: "c", variant_id: "half" }]
  expect(availableToLine(line, lines, 5)).toBe(3)
  expect(availableToLine(line, lines, 1)).toBe(0)
  expect(availableToLine(line, lines, null)).toBe(Infinity)
})
