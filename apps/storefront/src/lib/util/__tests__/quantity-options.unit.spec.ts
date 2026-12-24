import { quantityOptions } from "../quantity-options"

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
