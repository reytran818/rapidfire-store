import { listToText, moveBlock, textToList, toggleBlock } from "../shop-settings-api"

describe("shop settings page helpers", () => {
  it("alert lists round-trip through the text box", () => {
    expect(textToList("a@example.com\n b@example.com, c@example.com;;\n")).toEqual(["a@example.com", "b@example.com", "c@example.com"])
    expect(listToText(["a@example.com", "b@example.com"])).toBe("a@example.com\nb@example.com")
    expect(listToText(undefined)).toBe("")
  })

  it("the current order never moves and nothing moves above it", () => {
    const order = ["current", "buyAgain", "recent", "credit"]
    expect(moveBlock(order, "current", 1)).toBe(order)
    expect(moveBlock(order, "buyAgain", -1)).toBe(order)
    expect(moveBlock(order, "recent", -1)).toEqual(["current", "recent", "buyAgain", "credit"])
    expect(moveBlock(order, "credit", 1)).toBe(order)
    expect(moveBlock(order, "unknown", 1)).toBe(order)
  })

  it("blocks can be hidden and shown, the current order cannot", () => {
    expect(toggleBlock(["current", "recent"], "recent")).toEqual(["current"])
    expect(toggleBlock(["current"], "recent")).toEqual(["current", "recent"])
    expect(toggleBlock(["current", "recent"], "current")).toEqual(["current", "recent"])
  })
})
