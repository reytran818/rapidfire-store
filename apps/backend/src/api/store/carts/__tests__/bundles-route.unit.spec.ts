import { addBundleToCart } from "../../../../lib/deals/bundle-service"
import { endHandOver, ORDERED_ALREADY } from "../../../../lib/octopay/hand-over"
import { POST } from "../[id]/bundles/route"

// A guest's cart with a deal in it gets no answer from Main Store any more, not even that it was paid. So whatever is open there ends first.

jest.mock("../../../../lib/deals/bundle-service", () => ({ addBundleToCart: jest.fn() }))
jest.mock("../../../../lib/octopay/hand-over", () => ({ ...jest.requireActual("../../../../lib/octopay/hand-over"), endHandOver: jest.fn() }))

const scope = {}
const steps: string[] = []
const add = () => {
  const json = jest.fn()
  const req = { scope, params: { id: "cart_1" }, validatedBody: { deal_id: "deal_1", variation_index: 1, selections: [{ product_id: "prod_1", quantity: 4 }] } }
  return POST(req as never, { status: () => ({ json }) } as never).then(() => json.mock.calls[0][0])
}

beforeEach(() => {
  steps.length = 0
  jest.mocked(endHandOver).mockReset().mockImplementation(async () => { await Promise.resolve(); steps.push("ended") })
  // The service runs the last argument once the pick is found good.
  jest.mocked(addBundleToCart).mockReset().mockImplementation(async (_scope, _input, beforeAdding) => { steps.push("judged"); await beforeAdding!(); steps.push("added"); return { title: "Mix & Match" } as never })
})

it("adds a deal once no payment of the cart is open at the main store", async () => {
  await expect(add()).resolves.toEqual({ bundle: { title: "Mix & Match" } })
  expect(endHandOver).toHaveBeenCalledWith(scope, "cart_1")
  expect(steps).toEqual(["judged", "ended", "added"])
  expect(addBundleToCart).toHaveBeenCalledWith(scope, expect.objectContaining({ cartId: "cart_1", dealId: "deal_1", variationIndex: 1 }), expect.any(Function))
})

it("adds none to a cart that is paid there", async () => {
  jest.mocked(endHandOver).mockRejectedValue(new Error(ORDERED_ALREADY))
  await expect(add()).rejects.toThrow(ORDERED_ALREADY)
  expect(steps).toEqual(["judged"])
})

it("leaves the payment there open for a pick that is refused", async () => {
  jest.mocked(addBundleToCart).mockRejectedValue(new Error("Pick 4 units."))
  await expect(add()).rejects.toThrow("Pick 4 units.")
  expect(endHandOver).not.toHaveBeenCalled()
})
