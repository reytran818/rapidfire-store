// Which cart the cart page shows, and when it leads somewhere else instead.
import { renderToStaticMarkup } from "react-dom/server"
import { readCartOrMissing } from "@lib/data/cart"
import { paidOnMainStore } from "@lib/data/main-store"
import { redirect } from "next/navigation"
import Cart from "../page"

jest.mock("@lib/data/cart", () => ({ readCartOrMissing: jest.fn(), listCartOptions: async () => ({ shipping_options: [] }) }))
jest.mock("@lib/data/customer", () => ({ retrieveCustomer: async () => null }))
jest.mock("@lib/data/main-store", () => ({ paidOnMainStore: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn((url: string) => { throw new Error(`to ${url}`) }) }))
jest.mock("@modules/cart/templates", () => ({ __esModule: true, default: ({ cart }: { cart: { id: string } | null }) => `cart ${cart?.id}` }))
jest.mock("@modules/tracking/clarity-mask", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => children }))
jest.mock("@modules/email/recovery-notice", () => ({ __esModule: true, default: () => null }))

const cart = { id: "cart_1", items: [{ id: "line_1", quantity: 1 }] }
const page = async () => renderToStaticMarkup(await Cart({ params: Promise.resolve({ countryCode: "us" }) }))

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(readCartOrMissing).mockResolvedValue(cart as never)
  jest.mocked(paidOnMainStore).mockResolvedValue(false)
})

it("shows the cart of this browser, or that there is none", async () => {
  expect(await page()).toBe("cart cart_1")
  jest.mocked(readCartOrMissing).mockResolvedValue(null)
  expect(await page()).toBe("cart undefined")
  expect(redirect).not.toHaveBeenCalled()
})

it("never calls a cart empty that could not be read", async () => {
  jest.mocked(readCartOrMissing).mockRejectedValue(new Error("timeout"))
  expect(await page()).toContain("We could not load your cart")
})

it("does not offer an order again: checkout leads to it", async () => {
  jest.mocked(readCartOrMissing).mockResolvedValue({ ...cart, completed_at: "2026-12-26T10:00:00.000Z" } as never)
  await expect(page()).rejects.toThrow("to /us/checkout")
})

it("does not offer again what was paid at Main Store, also when the shopper never came back from there", async () => {
  jest.mocked(paidOnMainStore).mockResolvedValue(true)
  await expect(page()).rejects.toThrow("to /us/checkout/return")
})
