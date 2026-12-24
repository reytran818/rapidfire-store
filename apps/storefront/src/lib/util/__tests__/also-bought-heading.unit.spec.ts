import { alsoBoughtHeading } from "../also-bought-heading"

describe("alsoBoughtHeading", () => {
  it("uses purchase wording only when every card is a co-purchase", () => {
    expect(alsoBoughtHeading([{ basis: "co_purchase" }, { basis: "co_purchase" }]).title).toBe("Customers also bought")
  })
  it("calls fallback similarity cards related products", () => {
    expect(alsoBoughtHeading([{ basis: "similar" }]).title).toBe("Related products")
    expect(alsoBoughtHeading([{ basis: "co_purchase" }, { basis: "similar" }]).title).toBe("Related products")
    expect(alsoBoughtHeading([{ basis: "popular" }]).title).toBe("Related products")
    expect(alsoBoughtHeading([{}]).title).toBe("Related products")
    expect(alsoBoughtHeading([]).title).toBe("Related products")
  })
})
