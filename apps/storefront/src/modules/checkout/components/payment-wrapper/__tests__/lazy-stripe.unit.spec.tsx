/** @jest-environment jsdom */
// Stripe.js is a third-party script: it must be requested only when a card session is actually shown, never because
// the checkout module was imported. The main `@stripe/stripe-js` entry injects the script as an import side effect,
// so the wrapper must use the `/pure` entry and call loadStripe lazily.
import React, { act } from "react"
import { createRoot } from "react-dom/client"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
jest.mock("@octopay/medusa-storefront", () => ({ isOctoPayProvider: () => false }))
// Stripe starts only on the payment or review step (step-stripe.unit.spec.tsx covers the other steps).
jest.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams({ step: "payment" }) }))

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const stripeScripts = () =>
  Array.from(document.querySelectorAll("script")).filter((s) => /js\.stripe\.com/.test(s.getAttribute("src") ?? ""))

const cart = (providerId: string) =>
  ({ id: "cart_1", payment_collection: { payment_sessions: [{ id: "ps_1", status: "pending", provider_id: providerId, data: { client_secret: "cs_test" } }] } }) as never

describe("PaymentWrapper Stripe loading", () => {
  const env = process.env
  afterEach(() => {
    process.env = env
    document.head.innerHTML = ""
    document.body.innerHTML = ""
    jest.resetModules()
    jest.dontMock("@stripe/stripe-js/pure")
  })

  it("does not add the Stripe script when the module is imported or a non-card session renders", async () => {
    process.env = { ...env, NEXT_PUBLIC_STRIPE_KEY: "pk_test_example" }
    const { default: PaymentWrapper } = await import("../index")
    await tick()
    const host = document.createElement("div")
    document.body.appendChild(host)
    await act(async () => {
      createRoot(host).render(<PaymentWrapper cart={cart("pp_cashapp_default")}><p>child</p></PaymentWrapper>)
    })
    await tick()
    expect(stripeScripts()).toHaveLength(0)
    expect(host.textContent).toBe("child")
  })

  it("loads Stripe only when a card session is shown, and only once", async () => {
    process.env = { ...env, NEXT_PUBLIC_STRIPE_KEY: "pk_test_example" }
    const loadStripe = jest.fn(() => new Promise(() => {}))
    jest.doMock("@stripe/stripe-js/pure", () => ({ loadStripe }))
    jest.doMock("../stripe-wrapper", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
    const { default: PaymentWrapper } = await import("../index")
    expect(loadStripe).not.toHaveBeenCalled()
    const host = document.createElement("div")
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(<PaymentWrapper cart={cart("pp_cashapp_default")}><p>child</p></PaymentWrapper>)
    })
    expect(loadStripe).not.toHaveBeenCalled()
    await act(async () => {
      root.render(<PaymentWrapper cart={cart("pp_stripe_stripe")}><p>child</p></PaymentWrapper>)
    })
    await act(async () => {
      root.render(<PaymentWrapper cart={cart("pp_stripe_stripe")}><p>again</p></PaymentWrapper>)
    })
    expect(loadStripe).toHaveBeenCalledTimes(1)
    expect(loadStripe).toHaveBeenCalledWith("pk_test_example", undefined)
  })

  it("never loads Stripe without a publishable key", async () => {
    process.env = { ...env, NEXT_PUBLIC_STRIPE_KEY: "", NEXT_PUBLIC_MEDUSA_PAYMENTS_PUBLISHABLE_KEY: "" }
    const loadStripe = jest.fn()
    jest.doMock("@stripe/stripe-js/pure", () => ({ loadStripe }))
    const { default: PaymentWrapper } = await import("../index")
    const host = document.createElement("div")
    document.body.appendChild(host)
    await act(async () => {
      createRoot(host).render(<PaymentWrapper cart={cart("pp_stripe_stripe")}><p>child</p></PaymentWrapper>)
    })
    expect(loadStripe).not.toHaveBeenCalled()
    expect(host.textContent).toBe("child")
  })
})
