import { guardCreditNewSession, guardCreditRequote, guardCreditCardStart } from "../before-payment"
import { assertStoreCreditValid } from "../guard"

jest.mock("../guard", () => ({ assertStoreCreditValid: jest.fn() }))

it.each([
  ["new session", () => guardCreditNewSession, { params: { id: "collection" }, body: {} }, { cart: { id: "cart_test" } }],
  ["crypto re-quote", () => guardCreditRequote, { params: { id: "session" }, body: {} }, { payment_collection: { cart: { id: "cart_test" } } }],
  ["card start", () => guardCreditCardStart, { body: { cart_id: "cart_test" } }, {}],
] as const)("validates credit before %s can move money", async (_name, getGuard, request, row) => {
  const scope = { resolve: () => ({ graph: async () => ({ data: [row] }) }) }
  const next = jest.fn()
  ;(assertStoreCreditValid as jest.Mock).mockRejectedValueOnce(new Error("credit disabled"))
  await getGuard()({ ...request, scope } as never, {} as never, next)
  expect(assertStoreCreditValid).toHaveBeenCalledWith(scope, "cart_test")
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: "credit disabled" }))
})
