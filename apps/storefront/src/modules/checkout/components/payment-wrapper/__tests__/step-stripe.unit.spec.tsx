/** @jest-environment jsdom */
// The wrapper surrounds every checkout step, so a pending card session alone must not start Stripe: a fresh load of
// the address step would request the third-party script with no card form on screen. Stripe.js loads the first time
// the payment or review step is shown, and that one instance is kept when the shopper moves between steps.
// The real StripeWrapper (and Elements) render here; only the network loader and the URL are stand-ins.
// Each test loads its own copy of the wrapper (fresh module-level Stripe cache) together with React and React DOM,
// so the copies agree.
type Loaded = {
  React: typeof import("react")
  createRoot: typeof import("react-dom/client").createRoot
  PaymentWrapper: typeof import("../index").default
  StripeContext: typeof import("../stripe-wrapper").StripeContext
}
const loadFresh = (): Loaded => {
  let loaded!: Loaded
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports -- isolateModules needs synchronous requires */
    loaded = {
      React: require("react"),
      createRoot: require("react-dom/client").createRoot,
      PaymentWrapper: require("../index").default,
      StripeContext: require("../stripe-wrapper").StripeContext,
    }
    /* eslint-enable @typescript-eslint/no-require-imports */
  })
  return loaded
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// @stripe/react-stripe-js is hoisted to the monorepo root, where `react` is the admin's 18.x copy; the Next build
// resolves it to the storefront's React (as scripts/one-react.cjs does for Node). Do the same here.
jest.mock("../../../../../../../../node_modules/react", () => jest.requireActual("react"))
jest.mock("@octopay/medusa-storefront", () => ({ isOctoPayProvider: () => false }))

let step: string | null = null
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(step ? { step } : {}),
}))

const loadStripe = jest.fn(() => new Promise(() => {}))
jest.mock("@stripe/stripe-js/pure", () => ({ loadStripe: (...args: unknown[]) => (loadStripe as jest.Mock)(...args) }))

const cart = {
  id: "cart_1",
  payment_collection: {
    payment_sessions: [{ id: "ps_1", status: "pending", provider_id: "pp_stripe_stripe", data: { client_secret: "cs_test" } }],
  },
} as never

describe("PaymentWrapper loads Stripe only on the payment and review steps", () => {
  const env = process.env
  beforeEach(() => {
    process.env = { ...env, NEXT_PUBLIC_STRIPE_KEY: "pk_test_example" }
    loadStripe.mockClear()
    step = null
  })
  afterEach(() => {
    process.env = env
    document.body.innerHTML = ""
  })

  it("does not load Stripe on the address step, loads once on payment, keeps that one on review and back", async () => {
    const { React, createRoot, PaymentWrapper, StripeContext } = loadFresh()
    const { act, useContext } = React
    let mounts = 0
    const Probe = () => {
      React.useEffect(() => {
        mounts += 1
      }, [])
      return <p>{useContext(StripeContext) ? "stripe" : "plain"}</p>
    }
    const host = document.createElement("div")
    document.body.appendChild(host)
    const root = createRoot(host)
    const show = async (s: string | null) => {
      step = s
      await act(async () => {
        root.render(
          <PaymentWrapper cart={cart}>
            <Probe />
          </PaymentWrapper>
        )
      })
    }

    await show("address")
    expect(loadStripe).not.toHaveBeenCalled()
    expect(host.textContent).toBe("plain")
    await show("delivery")
    expect(loadStripe).not.toHaveBeenCalled()

    await show("payment")
    expect(loadStripe).toHaveBeenCalledTimes(1)
    expect(host.textContent).toBe("stripe")

    await show("review")
    await show("payment")
    await show("review")
    expect(loadStripe).toHaveBeenCalledTimes(1)
    expect(host.textContent).toBe("stripe")

    // Back to an earlier step: the loaded instance stays (no second load, no torn-down card form).
    await show("address")
    expect(loadStripe).toHaveBeenCalledTimes(1)
    // The checkout form is not remounted when Stripe starts.
    expect(mounts).toBe(1)
    act(() => root.unmount())
  })

  it("a fresh load straight onto the review step loads Stripe once", async () => {
    const { React, createRoot, PaymentWrapper } = loadFresh()
    const { act } = React
    const host = document.createElement("div")
    document.body.appendChild(host)
    const root = createRoot(host)
    step = "review"
    await act(async () => {
      root.render(<PaymentWrapper cart={cart}><p>child</p></PaymentWrapper>)
    })
    expect(loadStripe).toHaveBeenCalledTimes(1)
    act(() => root.unmount())
  })
})
