import { observe } from "../reconcile"
import { firstCheckout } from "../../../modules/loyalty/lib/friends"

jest.mock("../../../modules/loyalty/lib/friends", () => ({ firstCheckout: jest.fn(), configuration: jest.fn(), settle: jest.fn() }))

const row = { id: "fr", state: "joined", order_id: null } as never
const first = (age: number) => ({ id: "ord", cart_id: null, created_at: new Date(Date.now() - age), buyer: "b", placed_by: null })

it("closes a claim as ineligible when the first order has no cart link and is not a draft", async () => {
  ;(firstCheckout as jest.Mock).mockResolvedValue(first(60 * 60 * 1000))
  await expect(observe({} as never, { execute: jest.fn() } as never, row)).resolves.toMatchObject({ orderId: "ord", eligible: false, paidAt: null })
})

it("waits while the order is too young for its cart link to be missing for good", async () => {
  ;(firstCheckout as jest.Mock).mockResolvedValue(first(1000))
  await expect(observe({} as never, { execute: jest.fn() } as never, row)).resolves.toBeNull()
})

it("does nothing when there is no order at all", async () => {
  ;(firstCheckout as jest.Mock).mockResolvedValue(undefined)
  await expect(observe({} as never, { execute: jest.fn() } as never, row)).resolves.toBeNull()
})
