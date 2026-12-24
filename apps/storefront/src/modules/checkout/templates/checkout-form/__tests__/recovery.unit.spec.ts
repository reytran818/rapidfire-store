import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import CheckoutForm from "../index"
import { getDeliveryWindows } from "@lib/data/delivery"

type StepProps = { stepNumber: number }

jest.mock("@lib/data/cart", () => ({
  isCartAgeVerifiedByCookie: async () => true,
}))
jest.mock("@lib/data/delivery", () => ({ getDeliveryWindows: jest.fn() }))
jest.mock("@lib/data/deals", () => ({ getPricingRules: async () => ({}) }))
jest.mock("@lib/data/fulfillment", () => ({
  listCartShippingMethods: async () => [],
}))
jest.mock("@lib/data/payment", () => ({
  listCartPaymentMethods: async () => [],
}))
jest.mock("@lib/util/age", () => ({ isCartAgeVerified: () => true }))
jest.mock("@modules/checkout/components/addresses", () =>
  function MockAddresses({ stepNumber }: StepProps) {
    return React.createElement("div", { "data-step": stepNumber }, "Address")
  },
)
jest.mock("@modules/checkout/components/delivery-window", () =>
  function MockDeliveryWindow({ stepNumber }: StepProps) {
    return React.createElement("div", { "data-step": stepNumber }, "Delivery window")
  },
)
jest.mock("@modules/checkout/components/shipping", () =>
  function MockShipping({ stepNumber }: StepProps) {
    return React.createElement("div", { "data-step": stepNumber }, "Delivery")
  },
)
jest.mock("@modules/checkout/components/age-verification", () =>
  function MockAgeVerification({ stepNumber }: StepProps) {
    return React.createElement("div", { "data-step": stepNumber }, "Age verification")
  },
)
jest.mock(
  "@modules/checkout/components/payment",
  () =>
    function MockPayment({ stepNumber }: StepProps) {
      return React.createElement("div", { "data-step": stepNumber }, "Payment status controls")
    },
)
jest.mock(
  "@modules/checkout/components/review",
  () =>
    function MockReview({ stepNumber }: StepProps) {
      return React.createElement("div", { "data-step": stepNumber }, "Completion controls")
    },
)

it.each([true, false])(
  "renders payment and completion from server recovery eligibility: %s",
  async (payment_recovery) => {
    const getWindows = getDeliveryWindows as jest.Mock
    getWindows.mockResolvedValue({
      enabled: true,
      selected: null,
      windows: [],
      payment_recovery,
    })
    const element = await CheckoutForm({
      cart: { id: "cart_a" } as unknown as NonNullable<
        Parameters<typeof CheckoutForm>[0]["cart"]
      >,
      customer: null,
    })
    const html = renderToStaticMarkup(element!)
    expect(html.includes("Payment status controls")).toBe(payment_recovery)
    expect(html.includes("Completion controls")).toBe(payment_recovery)
  },
)

it("preserves controls for a historical unbound crypto quote without a submitted hash", async () => {
  const getWindows = getDeliveryWindows as jest.Mock
  getWindows.mockResolvedValue({
    enabled: true,
    selected: null,
    windows: [],
    payment_recovery: true,
  })
  const element = await CheckoutForm({
    cart: {
      id: "cart_a",
      payment_collection: {
        payment_sessions: [
          {
            provider_id: "pp_crypto_default",
            status: "pending",
            created_at: "2020-01-01T00:00:00Z",
            data: {},
          },
        ],
      },
    } as unknown as NonNullable<Parameters<typeof CheckoutForm>[0]["cart"]>,
    customer: null,
  })
  const html = renderToStaticMarkup(element!)
  expect(html).toContain("Payment status controls")
  expect(html).toContain("Completion controls")
})

it("keeps payment and completion controls when the delivery read failed", async () => {
  const getWindows = getDeliveryWindows as jest.Mock
  getWindows.mockResolvedValue({
    enabled: true,
    selected: null,
    windows: [],
    message: "Delivery windows could not be loaded. Please try again.",
    error: true,
  })
  const element = await CheckoutForm({
    cart: { id: "cart_a" } as unknown as NonNullable<
      Parameters<typeof CheckoutForm>[0]["cart"]
    >,
    customer: null,
  })
  const html = renderToStaticMarkup(element!)
  expect(html).toContain("Payment status controls")
  expect(html).toContain("Completion controls")
})

it.each<[boolean, boolean, string[]]>([
  [false, false, ["Address", "Delivery", "Age verification", "Payment status controls", "Completion controls"]],
  [true, false, ["Address", "Delivery window", "Delivery", "Age verification"]],
  [true, true, ["Address", "Delivery window", "Delivery", "Age verification", "Payment status controls", "Completion controls"]],
])("numbers the displayed steps with windows enabled=%s and reserved=%s", async (enabled, reserved, labels) => {
  jest.mocked(getDeliveryWindows).mockResolvedValue({
    enabled,
    selected: reserved ? { start: "start", end: "end", day: "day", label: "Window" } : null,
    windows: [],
    message: null,
  })
  const element = await CheckoutForm({
    cart: { id: "cart_a" } as NonNullable<Parameters<typeof CheckoutForm>[0]["cart"]>,
    customer: null,
  })
  const html = renderToStaticMarkup(element!)
  const steps = Array.from(html.matchAll(/data-step="(\d+)">([^<]+)</g))
  expect(steps.map(([, number, label]) => [Number(number), label])).toEqual(
    labels.map((label, index) => [index + 1, label])
  )
})
