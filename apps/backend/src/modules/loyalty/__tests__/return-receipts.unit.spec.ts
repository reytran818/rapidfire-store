import { ChangeActionType } from "@medusajs/framework/utils"
import { RECEIPT_ACTIONS, receivedUnits } from "../lib/return-receipts"

const round = (return_id: string | null, quantity: unknown, reference_id = "line_a", action = "RECEIVE_RETURN_ITEM") => ({ return_id, actions: [{ action, details: { reference_id, quantity } }] })
const line = (received_quantity: unknown) => ({ return_id: "return_1", item_id: "line_a", received_quantity })

it("names the two kinds of receipt as the order module does", () => {
  expect(RECEIPT_ACTIONS).toEqual([ChangeActionType.RECEIVE_RETURN_ITEM, ChangeActionType.RECEIVE_DAMAGED_RETURN_ITEM])
})
it("adds up the rounds of this return and this line only, damaged units included", () => {
  const rounds = [round("return_1", 2), round("return_1", 1, "line_a", "RECEIVE_DAMAGED_RETURN_ITEM"), round("return_2", 4), round("return_1", 4, "line_b"),
    round("return_1", 4, "line_a", "SHIPPING_ADD"), round(null, 4), { return_id: "return_1" }, { return_id: "return_1", actions: [{ action: "RECEIVE_RETURN_ITEM", details: null }] }]
  expect(receivedUnits(line(1), rounds)).toBe(3)
})
it("keeps the number of the line when no round explains it, and never makes up a receipt", () => {
  expect(receivedUnits(line(2), [])).toBe(2)
  expect(receivedUnits(line(0), [round("return_1", 2)])).toBe(0)
  expect(receivedUnits(line(undefined), [round("return_1", 2)])).toBeUndefined()
})
