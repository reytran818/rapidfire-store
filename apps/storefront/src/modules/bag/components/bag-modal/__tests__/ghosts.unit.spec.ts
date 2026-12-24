import { removedLines } from "../ghosts"

const line = (id: string) => ({ id })

it("slides out a line the shopper removed from the same cart", () => {
  expect(
    removedLines({ cartId: "cart_a", lines: [line("a1"), line("a2")] }, { cartId: "cart_a", lines: [line("a2")] })
  ).toEqual([{ line: line("a1"), index: 0 }])
})

it("never shows a replaced cart's lines as removed lines of the new cart", () => {
  expect(
    removedLines({ cartId: "cart_a", lines: [line("a1"), line("a2")] }, { cartId: "cart_b", lines: [line("b1")] })
  ).toEqual([])
})

it("treats the first created cart after no cart as the same bag", () => {
  expect(removedLines({ cartId: null, lines: [] }, { cartId: "cart_new", lines: [line("n1")] })).toEqual([])
})
