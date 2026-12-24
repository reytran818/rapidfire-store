import { renderToStaticMarkup } from "react-dom/server"
import { redirect } from "next/navigation"
import { readCartOrMissing } from "@lib/data/cart"
import Checkout from "../page"

jest.mock("next/navigation", () => ({ redirect: jest.fn(() => { throw new Error("NEXT_REDIRECT") }) }))
jest.mock("@lib/data/cart", () => ({ readCartOrMissing: jest.fn() }))
jest.mock("@lib/data/customer", () => ({ retrieveCustomer: jest.fn() }))
jest.mock("@modules/checkout/components/payment-wrapper", () => function PaymentWrapperMock() { return null })
jest.mock("@modules/checkout/templates/checkout-form", () => function CheckoutFormMock() { return null })
jest.mock("@modules/checkout/templates/checkout-summary", () => ({ __esModule: true, default: function SummaryMock() { return null }, CheckoutTotals: function TotalsMock() { return null } }))
jest.mock("@modules/tracking/commerce-trackers", () => ({ TrackCheckout: function TrackMock() { return null } }))

const params = Promise.resolve({ countryCode: "us" })

describe("checkout without a readable cart", () => {
  it("sends a shopper with no cart to the cart page instead of Page not found", async () => {
    jest.mocked(readCartOrMissing).mockResolvedValue(null)
    await expect(Checkout({ params })).rejects.toThrow("NEXT_REDIRECT")
    expect(redirect).toHaveBeenCalledWith("/us/cart")
  })

  it("says the cart could not be loaded when the read fails, without a redirect", async () => {
    jest.mocked(redirect).mockClear()
    jest.mocked(readCartOrMissing).mockRejectedValue(new Error("timeout"))
    const html = renderToStaticMarkup(await Checkout({ params }))
    expect(html).toContain("We could not load your cart")
    expect(html).toContain('role="alert"')
    expect(redirect).not.toHaveBeenCalled()
  })
})
