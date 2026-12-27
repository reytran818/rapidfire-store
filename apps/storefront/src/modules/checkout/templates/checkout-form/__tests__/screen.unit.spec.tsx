// What the server decides for the checkout: the methods and their order, what the browser is given, and which payment waits for
// its own step. The screen itself is a stand-in that keeps what it is given, except where the drawn page is the point.
import type { HttpTypes } from "@medusajs/types"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { redirect } from "next/navigation"
import { getAffiliateConfig } from "@lib/data/affiliate"
import { retrieveCustomer } from "@lib/data/customer"
import { getPricingRules } from "@lib/data/deals"
import { getDeliveryWindows } from "@lib/data/delivery"
import { calculatePriceForShippingOption, listCartShippingMethods } from "@lib/data/fulfillment"
import { handOverState, mainStoreJoined } from "@lib/data/main-store"
import { listCartPaymentMethods } from "@lib/data/payment"
import type { CheckoutScreenProps } from "@modules/checkout/components/one-screen"
import CheckoutForm from "../index"

const screen = jest.fn((_props: CheckoutScreenProps): React.ReactNode => null)
const step = jest.fn((_props: { cart: HttpTypes.StoreCart }) => null)
jest.mock("@modules/products/components/product-photo/static", () => ({ __esModule: true, default: () => null, getProductPhotoAttributes: () => null }))
jest.mock("@modules/checkout/components/one-screen", () => function ScreenMock(props: CheckoutScreenProps) { return screen(props) })
jest.mock("@modules/checkout/components/payment-step", () => function StepMock(props: { cart: HttpTypes.StoreCart }) { step(props); return <p>[payment step]</p> })

jest.mock("next/navigation", () => ({
  redirect: jest.fn((url: string) => { throw new Error(`redirect ${url}`) }),
  useRouter: () => ({ push() {}, refresh() {} }),
  usePathname: () => "/us/checkout",
  useParams: () => ({ countryCode: "us" }),
  useSearchParams: () => new URLSearchParams(),
}))
jest.mock("next/dynamic", () => () => () => null)
jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
jest.mock("@octopay/medusa-storefront", () => ({ isOctoPayProvider: (id?: string | null) => !!id?.startsWith("pp_octopay") }))
jest.mock("@modules/common/components/localized-client-link", () => mockLink)
jest.mock("@modules/common/components/localized-client-link/outer", () => mockLink)
function mockLink({ href, children, ...props }: { href: string; children?: React.ReactNode }) {
  return <a href={`/us${href}`} {...props}>{children}</a>
}
jest.mock("@lib/bag/actions", () => new Proxy({}, { get: () => jest.fn() }))
jest.mock("@lib/tracking/track", () => ({ track: jest.fn() }))
jest.mock("@lib/data/affiliate", () => ({ getAffiliateConfig: jest.fn() }))
jest.mock("@lib/data/customer", () => ({ retrieveCustomer: jest.fn() }))
jest.mock("@lib/data/deals", () => ({ getPricingRules: jest.fn() }))
jest.mock("@lib/data/delivery", () => ({ getDeliveryWindows: jest.fn() }))
jest.mock("@lib/data/fulfillment", () => ({ listCartShippingMethods: jest.fn(), calculatePriceForShippingOption: jest.fn() }))
jest.mock("@lib/data/main-store", () => ({ mainStoreJoined: jest.fn(), handOverState: jest.fn() }))
jest.mock("@lib/data/payment", () => ({ listCartPaymentMethods: jest.fn() }))

const MAIN_STORE = "pp_octopay_forward"
const home = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", postal_code: "90001", city: "Los Angeles", country_code: "us", province: "CA" }
const cashAppData = { cashtag: "ExampleTag", amount: "72.99", reference: "RF-7K2Q", pay_url: "https://cash.app/$ExampleTag/72.99", recipient_name: "Example Name", expires_at: "2026-12-27T05:26:00.000Z" }
const rules = { crypto_discount_percent: null, cashapp_fee_percent: null, first_order_free_shipping: null, store_credit: false }

const session = (provider_id: string, data: object = {}, status = "pending") => ({ id: `payses_${provider_id}`, provider_id, status, data, amount: 72.99 })
/** A cart that has everything but its payment. */
const full = (more: object = {}, sessions: object[] = []) => ({
  id: "cart_1", currency_code: "usd", total: 72.99, item_total: 60, shipping_total: 12.99, email: "ana@example.com",
  region: { id: "reg_1", countries: [{ iso_2: "us", display_name: "United States" }] },
  shipping_address: home, billing_address: home,
  shipping_methods: [{ shipping_option_id: "so_standard" }],
  metadata: { age_verification: { attested_at: "2026-12-25T10:00:00.000Z", cart_id: "cart_1", sig: "signature" }, note: "private note" },
  payment_collection: { id: "paycol_1", payment_sessions: sessions },
  items: [{ id: "item_1", quantity: 2, unit_price: 30, total: 60, original_total: 60, title: "Blue Dream", product_title: "Blue Dream" }],
  ...more,
}) as unknown as HttpTypes.StoreCart

const offer = (...ids: string[]) => jest.mocked(listCartPaymentMethods).mockResolvedValue(ids.map((id) => ({ id })) as never)
beforeEach(() => {
  jest.clearAllMocks()
  screen.mockReturnValue(null)
  jest.mocked(getAffiliateConfig).mockResolvedValue(null as never)
  jest.mocked(retrieveCustomer).mockResolvedValue(null)
  jest.mocked(getPricingRules).mockResolvedValue(rules)
  jest.mocked(getDeliveryWindows).mockResolvedValue({ enabled: false, selected: null, windows: [], message: null } as never)
  jest.mocked(listCartShippingMethods).mockResolvedValue([{ id: "so_standard", name: "Standard Shipping", price_type: "flat", amount: 12.99 }] as never)
  jest.mocked(mainStoreJoined).mockResolvedValue(null)
  jest.mocked(handOverState).mockResolvedValue("none")
  offer("pp_cashapp_default")
})

const draw = async (cart: HttpTypes.StoreCart = full(), address: { step?: string; pm?: string } = {}) =>
  renderToStaticMarkup(await CheckoutForm({ cart, countryCode: "us", ...address }))
const given = () => screen.mock.calls[0][0]
const names = () => given().payments.map(({ name }) => name)

describe("the payment methods", () => {
  it("are what the backend offers: only Cash App today, with no word about crypto or a discount", async () => {
    await draw()
    expect(names()).toEqual(["Cash App"])
    expect(given().payments[0]).toMatchObject({ line: null, note: "Place your order, then check the next page for the amount and note. Pay once in Cash App. We ship once our team confirms your payment." })
    expect(JSON.stringify(given().payments)).not.toMatch(/crypto|% off|% fee/i)
  })

  it("have Main Store first and chosen as soon as the store is joined to its main store, with Cash App second", async () => {
    jest.mocked(mainStoreJoined).mockResolvedValue(true)
    await draw(full({ payment_collection: null }))
    expect(given().payments.map(({ id }) => id)).toEqual([MAIN_STORE, "pp_cashapp_default"])
    expect(names()).toEqual(["Main Store", "Cash App"])
    expect(given().payWith).toBe(MAIN_STORE)
    expect(given().payments[0].note).toBe("Pay on Main Store. Come back here to check your order.")
  })

  it("have no Main Store while the join is not finished", async () => {
    jest.mocked(mainStoreJoined).mockResolvedValue(false)
    await draw()
    expect(names()).toEqual(["Cash App"])
    expect(given().partial).toBe(false)
  })

  it("leave out every card and say that some may be missing when the backend does not say how the store takes them", async () => {
    jest.mocked(mainStoreJoined).mockResolvedValue(undefined)
    offer("pp_octopay_native", "pp_cashapp_default")
    await draw()
    expect(names()).toEqual(["Cash App"])
    expect(given()).toMatchObject({ partial: true, payWith: "pp_cashapp_default" })
  })

  it("keep the method of a payment that is open", async () => {
    jest.mocked(mainStoreJoined).mockResolvedValue(true)
    await draw(full({}, [session("pp_cashapp_default", cashAppData)]))
    expect(given().payWith).toBe("pp_cashapp_default")
  })

  it("name the fee and the discount of a rule that is on, and which line of the cart carries it", async () => {
    jest.mocked(getPricingRules).mockResolvedValue({ ...rules, cashapp_fee_percent: 5, crypto_discount_percent: 5 })
    offer("pp_cashapp_default", "pp_crypto_default")
    await draw()
    expect(given().payments).toEqual([
      expect.objectContaining({ name: "Cash App (+5% fee)", line: "payment_method_fee", note: expect.stringContaining("A 5% Cash App processing fee is added to your total.") }),
      expect.objectContaining({ name: "Crypto (5% off)", line: "payment_method_discount", note: expect.stringContaining("5% off your items") }),
    ])
  })

  it("never include the test provider of a real store", async () => {
    const env = process.env as Record<string, string | undefined>
    const old = env.NODE_ENV
    env.NODE_ENV = "production"
    try {
      offer("pp_system_default", "pp_cashapp_default")
      await draw()
    } finally { env.NODE_ENV = old }
    expect(names()).toEqual(["Cash App"])
  })
})

describe("what the browser gets", () => {
  // QA 2026-12-25: the biggest button of the last checkout step was "Open Cash App", above "Place order". Whoever pressed
  // it first paid without an order, with a note that belongs to no order. The details belong to the page of an order.
  it("holds no cashtag, reference or payment link before there is an order", async () => {
    await draw(full({}, [session("pp_cashapp_default", cashAppData)]))
    const props = JSON.stringify({ ...given(), items: null, codes: null })
    expect(props).not.toMatch(/ExampleTag|RF-7K2Q|cash\.app|Example Name/)
    expect(props).not.toMatch(/signature|private note|payment_collection/)
  })

  it("draws no way to pay before there is an order", async () => {
    const { default: CheckoutScreen } = jest.requireActual<typeof import("@modules/checkout/components/one-screen")>("@modules/checkout/components/one-screen")
    screen.mockImplementation((props) => <CheckoutScreen {...props} />)
    const html = await draw(full({}, [session("pp_cashapp_default", cashAppData)]))
    expect(html).toContain("Place your order, then check the next page")
    expect(html).toContain("Place order · $72.99")
    expect(html).not.toMatch(/ExampleTag|RF-7K2Q|cash\.app/)
    // Works before the page's script: native radio buttons and fields, ticked and filled in by the server.
    expect(html).toMatch(/<input type="radio"[^>]*name="provider_id"[^>]*checked=""[^>]*value="pp_cashapp_default"/)
    expect(html).toMatch(/value="ana@example.com"/)
  })

  it("is the delivery options with prices the store worked out, cheapest first and pickup last", async () => {
    jest.mocked(listCartShippingMethods).mockResolvedValue([
      { id: "so_pickup", name: "Pickup", price_type: "flat", amount: 0, service_zone: { fulfillment_set: { type: "pickup", location: { address: { address_1: "1 Shop St", city: "Los Angeles" } } } } },
      { id: "so_express", name: "Express", price_type: "flat", amount: 25 },
      { id: "so_far", name: "By distance", price_type: "calculated" },
      { id: "so_lost", name: "No price", price_type: "calculated" },
    ] as never)
    jest.mocked(calculatePriceForShippingOption).mockImplementation(async (id) => (id === "so_far" ? { id, amount: 9 } : null) as never)
    await draw()
    expect(given().deliveries).toEqual([
      { id: "so_far", name: "By distance", amount: 9, place: null, available: true },
      { id: "so_express", name: "Express", amount: 25, place: null, available: true },
      { id: "so_lost", name: "No price", amount: null, place: null, available: false },
      { id: "so_pickup", name: "Pickup", amount: 0, place: "1 Shop St, Los Angeles", available: true },
    ])
    expect(calculatePriceForShippingOption).toHaveBeenCalledTimes(2)
  })

  it("asks for store credit only when the store has it, or the cart carries some", async () => {
    const codes = () => (React.Children.toArray((given().codes as React.ReactElement<{ children: React.ReactNode }>).props.children) as React.ReactElement<object>[]).map(({ props }) => Object.keys(props))
    await draw()
    expect(codes()).toHaveLength(1)
    screen.mockClear()
    await draw(full({ credit_lines: [{ amount: 5, reference: "store-credit" }] }))
    expect(codes()).toHaveLength(2)
    screen.mockClear()
    jest.mocked(getPricingRules).mockResolvedValue({ ...rules, store_credit: true })
    jest.mocked(getAffiliateConfig).mockResolvedValue({ allow_checkout_code: true } as never)
    await draw()
    expect(codes()).toHaveLength(3)
  })

  it("is what the cart holds as one text, which the press sends back", async () => {
    await draw(full({ items: [
      { id: "item_1", variant_id: "variant_b", quantity: 2, title: "Blue Dream", product_title: "Blue Dream" },
      { id: "item_2", variant_id: "variant_a", quantity: 1, title: "Gummies", product_title: "Gummies" },
    ] }))
    expect(given()).toMatchObject({ goods: "variant_a:1 variant_b:2", count: 3 })
  })

  it("tells a guest from a customer, and one customer from another", async () => {
    await draw()
    expect(given().owner).toBe("")
    screen.mockClear()
    jest.mocked(retrieveCustomer).mockResolvedValue({ id: "cus_1", email: "ana@example.com", addresses: [] } as never)
    await draw()
    expect(given().owner).toBe("cus_1")
  })
})

describe("a payment with a step of its own", () => {
  const crypto = (data: object = {}) => session("pp_crypto_default", { address: "0xabc", ...data })
  beforeEach(() => offer("pp_cashapp_default", "pp_crypto_default", "pp_octopay_native"))

  it("opens after the press, with nothing of another method and a way back", async () => {
    const html = await draw(full({}, [session("pp_cashapp_default", cashAppData, "canceled"), crypto()]), { step: "review" })
    expect(html).toContain(">How you’ll pay</h2>")
    expect(html).toContain("[payment step]")
    expect(html).toContain('href="/us/checkout?step=payment"')
    expect(html).toContain('id="checkout-terms"')
    expect(html).toContain('data-testid="checkout-edit-cart"')
    expect(step.mock.calls[0][0].cart.payment_collection!.payment_sessions!.map((one) => one.provider_id)).toEqual(["pp_crypto_default"])
    expect(screen).not.toHaveBeenCalled()
  })

  it("opens for the card of this store, whose payment starts there", async () => {
    expect(await draw(full(), { step: "review", pm: "pp_octopay_native" })).toContain("[payment step]")
  })

  it("is one press away again without that address: the form opens with the same method", async () => {
    await draw(full({}, [crypto()]))
    expect(step).not.toHaveBeenCalled()
    expect(given().payWith).toBe("pp_crypto_default")
  })

  it.each<[string, HttpTypes.StoreCart, { step?: string; pm?: string }]>([
    ["Cash App, which is paid after the order", full({}, [session("pp_cashapp_default", cashAppData)]), { step: "review" }],
    ["a cart without an email", full({ email: null }, [crypto()]), { step: "review" }],
    ["a cart without a delivery option", full({ shipping_methods: [] }, [crypto()]), { step: "review" }],
    ["a cart without the 21+ record", full({ metadata: null }, [crypto()]), { step: "review" }],
    ["a cart that is covered in full", full({ total: 0 }, [crypto()]), { step: "review" }],
    ["a method nobody offers", full(), { step: "review", pm: "pp_octopay_other" }],
    ["an address of the old review step", full(), { step: "review" }],
  ])("never opens for %s", async (_name, cart, address) => {
    await draw(cart, address)
    expect(step).not.toHaveBeenCalled()
    expect(screen).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])("opens an existing crypto session on review even if filtered out (offered: %s)", async (offered) => {
    offer(...(offered ? ["pp_crypto_default"] : []))
    const existing = crypto()
    expect(await draw(full({}, [existing]), { step: "review" })).toContain("[payment step]")
    expect(step.mock.calls[0][0].cart.payment_collection!.payment_sessions).toEqual([existing])
    expect(screen).not.toHaveBeenCalled()
  })

  it("keeps disabled providers out of new choices even with an open crypto session", async () => {
    offer("pp_cashapp_default")
    await draw(full({}, [crypto({ chain: "example", token: "test", amount: "30000001" })]))
    expect(step).not.toHaveBeenCalled()
    expect(names()).toEqual(["Cash App"])
  })

  it("does not open a canceled session or start a disabled card method", async () => {
    offer("pp_cashapp_default")
    await draw(full({}, [session("pp_crypto_default", {}, "canceled")]), { step: "review" })
    expect(step).not.toHaveBeenCalled()
    await draw(full(), { step: "review", pm: "pp_octopay_native" })
    expect(step).not.toHaveBeenCalled()
  })

  // The backend locks such a cart, so any other page would lead nowhere.
  it.each([{}, { step: "address" }, { step: "review", pm: "pp_octopay_native" }])("stays open once coins are on their way, whatever the address says (%p)", async (address) => {
    offer("pp_cashapp_default")
    const html = await draw(full({ metadata: null }, [crypto({ tx: { hash: "0x1", status: "pending" } })]), address)
    expect(html).toContain(">How you’ll pay</h2>")
    expect(html).toContain("[payment step]")
    expect(html).not.toContain("Edit checkout")
    expect(html).not.toContain("Edit cart")
  })

  const soon = () => new Date(Date.now() + 60_000).toISOString()
  const before = () => new Date(Date.now() - 60_000).toISOString()

  it.each<[string, object]>([
    ["is proven", session("pp_crypto_default", { verification: { sig: "x" } })],
    ["is proven and authorized", session("pp_crypto_default", {}, "authorized")],
    ["was named and can still be found", crypto({ pending_tx: { hash: "0x1" }, not_after: soon() })],
    ["was named and nobody can tell until when it counts", crypto({ pending_tx: { hash: "0x1" } })],
  ])("stays open while a transfer %s", async (_name, payment) => {
    // A newer payment of another method on the same cart changes nothing about that.
    await draw(full({}, [session("pp_cashapp_default", cashAppData), payment]))
    expect(screen).not.toHaveBeenCalled()
    expect(step.mock.calls[0][0].cart.payment_collection!.payment_sessions).toEqual([payment])
  })

  it("lets go of the cart once a transfer that nobody has seen cannot count any more, as the backend does", async () => {
    await draw(full({}, [crypto({ pending_tx: { hash: "0x1" }, not_after: before() })]))
    expect(step).not.toHaveBeenCalled()
    expect(given().payWith).toBe("pp_crypto_default")
  })
})

describe("a cart that was paid on the main store", () => {
  beforeEach(() => jest.mocked(mainStoreJoined).mockResolvedValue(true))

  it("goes to the page that says so, and is never paid twice", async () => {
    jest.mocked(handOverState).mockResolvedValue("paid")
    await expect(draw()).rejects.toThrow("redirect /us/checkout/return")
    expect(redirect).toHaveBeenCalledTimes(1)
  })

  it.each(["pending", "failed", "none", "refused", "absent", null] as const)("opens the checkout while the main store says %p", async (state) => {
    jest.mocked(handOverState).mockResolvedValue(state)
    await draw()
    expect(screen).toHaveBeenCalledTimes(1)
  })

  // Prices with tax, or a join that has ended: the cart could not go there now, but it can have gone there before.
  it.each([undefined, false])("is asked about as well when it is not offered just now (%p)", async (joined) => {
    jest.mocked(mainStoreJoined).mockResolvedValue(joined)
    jest.mocked(handOverState).mockResolvedValue("paid")
    await expect(draw()).rejects.toThrow("redirect /us/checkout/return")
  })

  it("is not asked about before it has an email: it cannot have been there", async () => {
    await draw(full({ email: null }))
    expect(screen).toHaveBeenCalledTimes(1)
    expect(handOverState).not.toHaveBeenCalled()
  })

  it("is not asked about in a store that is no sub-store", async () => {
    jest.mocked(mainStoreJoined).mockResolvedValue(null)
    await draw()
    expect(handOverState).not.toHaveBeenCalled()
  })
})
