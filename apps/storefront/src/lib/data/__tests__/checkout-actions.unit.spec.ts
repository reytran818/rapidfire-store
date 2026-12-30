import { ShopperMessage } from "@lib/util/action-result"
// The two server actions of the checkout against a small stand-in for the store API. It keeps one cart, so a test can say what
// that cart holds afterwards and which requests were sent, in which order.
type Request = "read" | "details" | "delivery" | "age" | "pricing" | "collection" | "session" | "complete" | "handover" | "state"

const RATES: Record<string, number> = { so_standard: 12.99, so_express: 25 }
const ITEMS = 100
let cart: {
  email: string | null
  metadata: { age_verification?: { attested_at: string; body?: unknown; dob?: string } } | null
  shipping_methods: { shipping_option_id: string; amount: number }[]
  shipping_address?: object
  billing_address?: object
  payment_collection?: { id: string; amount?: number; payment_sessions: object[] }
  /** The method the cart is priced for, and what store credit takes off. */
  priced?: string | null
  credit: number
  completed_at: string | null
} & Record<string, unknown>
let sent: Request[]
/** What goes wrong at a request: thrown once per entry. */
let trouble: Partial<Record<Request, unknown[]>>
/** Cash App fee in percent, credit to spend, session data, and a hook that runs just before a request is answered. */
let fee: number
let sessionData: Record<string, unknown>
let before: Partial<Record<Request, () => void>>
/** Who is signed in: nobody, unless a test says so. An error is what the question gives instead. */
let account: { id: string } | Error | null
/** What the main store answers when it is given the cart, and when it is asked about the payment. */
let page: Record<string, unknown>
let state: string
/** The delivery window that the cart holds, by its start; an error when it cannot be read. */
let held: string | null | Error
/** What another cart of this browser holds. */
let second: object[]
/** What the backend answers to a deal and to "Buy again", by the cart that is named. */
let bundles: jest.Mock
let again: jest.Mock
/** The cookies: the cart of this browser, and the mark of the one that it handed over to the main store. */
const jar: { cart?: string; handed?: string } = {}
const MARK = "_medusa_handed_over_cart_id"

const total = () => {
  const delivery = cart.shipping_methods[0]?.amount ?? 0
  const line = cart.priced?.startsWith("pp_cashapp") ? (ITEMS + delivery) * fee : 0
  return Math.max(0, Math.round((ITEMS + delivery + line - cart.credit) * 100) / 100)
}
const view = () => ({ ...cart, total: total() })
const answer = <T>(request: Request, value: () => T): T => {
  sent.push(request)
  const error = trouble[request]?.shift()
  if (error) throw error
  before[request]?.()
  return value()
}
/** A changed total deletes the payment session, as Medusa does. */
const change = (write: () => void) => {
  const old = total()
  write()
  if (total() !== old) cart.payment_collection = cart.payment_collection && { ...cart.payment_collection, payment_sessions: [] }
}

jest.mock("@lib/config", () => ({
  sdk: {
    client: { fetch: jest.fn() },
    store: { payment: { initiatePaymentSession: jest.fn() }, cart: { create: jest.fn(), createLineItem: jest.fn(), update: jest.fn(), addShippingMethod: jest.fn(), complete: jest.fn() } },
  },
}))
jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === MARK && jar.handed ? { value: jar.handed } : undefined),
    set: (name: string, value: string) => { if (name === MARK) jar.handed = value || undefined },
  }),
}))
// The mark is written and read by the real functions.
jest.mock("../cookies", () => ({
  ...jest.requireActual("../cookies"),
  getAuthHeaders: async () => ({}),
  getCacheOptions: async () => ({}),
  getCacheTag: async (tag: string) => tag,
  getCartId: async () => jar.cart,
  setCartId: async (id: string) => { jar.cart = id },
  removeCartId: async () => { delete jar.cart },
}))
jest.mock("../catalog", () => ({ getCatalogMeta: jest.fn() }))
const redirected = (url: string) => Object.assign(new Error("NEXT_REDIRECT"), { url })
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({
  redirect: (url: string) => { throw redirected(url) },
  unstable_rethrow: (error: Error) => { if (error.message === "NEXT_REDIRECT") throw error },
}))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))
jest.mock("../locale-actions", () => ({ getLocale: jest.fn() }))
jest.mock("../affiliate", () => ({ syncCartReferral: jest.fn(async () => null) }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (job: () => unknown) => job() }))
jest.mock("../recommendations", () => ({ reorder: (_headers: unknown, { cartId }: { cartId: string | null }) => again(cartId) }))

import { revalidateTag } from "next/cache"
import { sdk } from "@lib/config"
import { ORDER_UNCONFIRMED } from "@lib/util/order-outcome"
import { addBundleToBag } from "../deals"
import { reorderAction } from "../personalization"
import { getRegion } from "../regions"
import { applyPromotions, checkMainStoreOrder, saveCheckout, submitCheckout } from "../cart"

const reviewed = (message: string, status = 400) => Object.assign(new ShopperMessage(message), { status })
const refusal = (message: string, status = 400) => Object.assign(new Error(message), { status })
const lost = () => new TypeError("fetch failed")
const store = sdk.store.cart as unknown as Record<"create" | "createLineItem" | "update" | "addShippingMethod" | "complete", jest.Mock>

beforeEach(() => {
  cart = { id: "cart_1", currency_code: "usd", email: null, metadata: null, shipping_methods: [], credit: 0, completed_at: null }
  sent = []
  trouble = {}
  before = {}
  fee = 0
  sessionData = { cashtag: "$RapidFire", reference: "RF-7K2Q", amount: "112.99", pay_url: "https://cash.app/$RapidFire/112.99" }
  jar.cart = "cart_1"
  delete jar.handed
  second = []
  held = null
  bundles = jest.fn(async () => ({ bundle: { total_cents: 9500, savings_cents: 500, title: "Mix & Match" } }))
  again = jest.fn(async (cart_id: string | null) => ({ ok: true, cart_id: cart_id ?? "cart_new", added: [], skipped: [] }))
  page = { object: "checkout_forward", url: "https://main.example/pay/t_1" }
  state = "none"
  account = null
  jest.mocked(revalidateTag).mockClear()

  ;(sdk.client.fetch as unknown as jest.Mock).mockReset().mockImplementation(async (url: string, init: { method: string; body: Record<string, string | null> }) => {
    const named = url.split("/").at(-1)
    if (url === "/store/customers/me") {
      if (!account || account instanceof Error) throw account ?? refusal("Unauthorized", 401)
      return { customer: account }
    }
    if (url.endsWith("/delivery-window")) {
      if (held instanceof Error) throw held
      return { enabled: true, windows: [], message: null, selected: held && { start: held } }
    }
    if (init.method === "GET") return answer("read", () => ({ cart: /^cart_[23]$/.test(named!) ? { id: named, region_id: "reg_us", items: second } : view() }))
    if (url.endsWith("/age-verification")) {
      return answer("age", () => {
        cart.metadata = { ...cart.metadata, age_verification: { attested_at: `tick ${sent.length}`, body: init.body } }
        return {}
      })
    }
    if (url.endsWith("/bundles")) return bundles(url.split("/")[3], init.body)
    if (url === "/store/forward-checkout") return answer("handover", () => page)
    if (url === "/store/forward-checkout/status") return answer("state", () => ({ object: "checkout_forward_status", state, cart_id: init.body.cart_id }))
    if (url.endsWith("/payment-pricing")) {
      return answer("pricing", () => {
        change(() => { cart.priced = init.body.provider_id })
        return { payment_pricing: { total: total() } }
      })
    }
    return answer("collection", () => {
      cart.payment_collection = { id: "paycol_1", payment_sessions: [] }
      return { payment_collection: { id: "paycol_1" } }
    })
  })
  store.update.mockReset().mockImplementation(async (_id: string, { metadata, ...data }: { metadata?: object }) =>
    answer("details", () => {
      change(() => Object.assign(cart, data))
      // Medusa adds to the metadata, and drops a key that is written as "".
      const kept = Object.entries({ ...cart.metadata, ...metadata }).filter(([, value]) => (value as unknown) !== "")
      if (metadata) cart.metadata = Object.fromEntries(kept) as typeof cart.metadata
      return { cart: view() }
    })
  )
  store.addShippingMethod.mockReset().mockImplementation(async (_id: string, { option_id }: { option_id: string }) =>
    answer("delivery", () => {
      change(() => { cart.shipping_methods = [{ shipping_option_id: option_id, amount: RATES[option_id] }] })
      return { cart: view() }
    })
  )
  ;(sdk.store.payment.initiatePaymentSession as unknown as jest.Mock).mockReset().mockImplementation(
    async (_cart: unknown, { provider_id }: { provider_id: string }) =>
      answer("session", () => {
        const session = { provider_id, status: "pending", amount: total(), data: provider_id.startsWith("pp_cashapp") ? sessionData : {} }
        cart.payment_collection = { id: "paycol_1", amount: total(), payment_sessions: [session] }
        return { payment_collection: cart.payment_collection }
      })
  )
  store.complete.mockReset().mockImplementation(async () =>
    answer("complete", () => {
      cart.completed_at = "now"
      return { type: "order", order: { id: "order_1", shipping_address: { country_code: "us" } } }
    })
  )
})

const filled = {
  email: "ana@example.com",
  "shipping_address.first_name": "Ana",
  "shipping_address.last_name": "Diaz",
  "shipping_address.address_1": "12 Oak St",
  "shipping_address.address_2": "Apt 4",
  "shipping_address.city": "Los Angeles",
  "shipping_address.province": "California",
  "shipping_address.postal_code": "90001",
  "shipping_address.country_code": "us",
  same_as_billing: "on",
  shipping_option_id: "so_standard",
  attested: "on",
  provider_id: "pp_cashapp_default",
}
const save = (change: Record<string, string> = {}) => saveCheckout({ cartId: "cart_1", fields: { ...filled, ...change } })
const press = (change: Record<string, string> = {}, shownTotal = 112.99, shownGoods = "") =>
  submitCheckout({ cartId: "cart_1", fields: { ...filled, ...change }, shownTotal, shownGoods })
const order = () => expect.objectContaining({ message: "NEXT_REDIRECT", url: "/us/order/order_1/confirmed" })
/** Every press reads the cart, and asks whether the main store was paid for it. */
const READ: Request[] = ["read", "state"]
const PAY: Request[] = ["pricing", "collection", "session", "complete"]

describe("one press of Place order", () => {
  it("saves the whole form, opens the payment and places the order, one request after the other", async () => {
    await expect(press()).rejects.toEqual(order())
    expect(sent).toEqual([...READ, "details", "delivery", "age", ...PAY])
    expect(cart).toMatchObject({
      email: "ana@example.com",
      shipping_address: { address_1: "12 Oak St", address_2: "Apt 4", province: "CA" },
      metadata: { age_verification: { body: { attested: true } } },
    })
    expect(cart.billing_address).toEqual(cart.shipping_address)
    expect(jar).toEqual({})
  })

  it("writes nothing twice that was saved while the shopper typed, except the 21+ tick, which belongs to the press", async () => {
    await save()
    const early = cart.metadata!.age_verification!.attested_at
    sent = []
    await expect(press()).rejects.toEqual(order())
    expect(sent).toEqual([...READ, "age", ...PAY])
    expect(cart.metadata!.age_verification!.attested_at).not.toBe(early)
  })

  it("saves a separate billing address with its own apartment", async () => {
    const billing = Object.fromEntries(
      Object.entries(filled).filter(([name]) => name.startsWith("shipping_address.")).map(([name, value]) => [name.replace("shipping", "billing"), value])
    )
    await expect(press({ ...billing, same_as_billing: "", "billing_address.address_1": "9 Elm St", "billing_address.address_2": "Suite 200", "billing_address.province": "tx" })).rejects.toEqual(order())
    expect(cart.shipping_address).toMatchObject({ address_1: "12 Oak St", address_2: "Apt 4", province: "CA" })
    expect(cart.billing_address).toMatchObject({ address_1: "9 Elm St", address_2: "Suite 200", province: "TX" })
  })

  it.each([
    ["no email", { email: "" }, "email"],
    ["no state", { "shipping_address.province": "TEST" }, "shipping_address.province"],
    ["no delivery method", { shipping_option_id: "" }, "shipping_option_id"],
    ["no 21+ tick", { attested: "" }, "attested"],
  ])("stops at %s before it writes anything", async (_name, change, field) => {
    expect(await press(change)).toEqual({ ok: false, outcome: "stopped", message: "", errors: { [field]: expect.any(String) } })
    expect(sent).toEqual([...READ])
  })

  it("asks for the 21+ tick again although the cart holds an earlier one", async () => {
    await save()
    sent = []
    expect(await press({ attested: "" })).toMatchObject({ outcome: "stopped", errors: { attested: expect.any(String) } })
    expect(sent).toEqual([...READ])
  })

  it("places no order when the 21+ tick could not be kept", async () => {
    trouble.age = [lost()]
    expect(await press()).toMatchObject({ outcome: "stopped" })
    expect(sent).not.toContain("complete")
  })

  it("asks for a payment method, but not when store credit pays for everything", async () => {
    expect(await press({ provider_id: "" })).toMatchObject({ outcome: "stopped", errors: { provider_id: "Choose how to pay." } })
    expect(sent).not.toContain("complete")
    cart.credit = 200
    sent = []
    await expect(press({ provider_id: "" }, 0)).rejects.toEqual(order())
    expect(sent).toEqual([...READ, "age", "pricing", "complete"])
    expect(cart.priced).toBeNull()
  })
})

describe("the delivery window on the page", () => {
  const at = (shownWindow?: string) => submitCheckout({ cartId: "cart_1", fields: filled, shownTotal: 112.99, shownGoods: "", shownWindow })

  it("places no order when another tab reserved another one, and has the page drawn again", async () => {
    held = "2026-12-30T22:00:00.000Z"
    expect(await at("2026-12-30T18:00:00.000Z")).toEqual({ ok: false, outcome: "stopped", message: "Your delivery window changed. Check it, then place your order." })
    expect(sent).toEqual([...READ])
    expect(revalidateTag).toHaveBeenCalledWith("carts")
  })

  it.each([
    ["is the one on the page", "2026-12-30T18:00:00.000Z"],
    ["is gone, which the backend judges", null],
    ["cannot be read, which the backend judges", lost()],
  ])("places the order when the one of the cart %s", async (_name, now) => {
    held = now
    await expect(at("2026-12-30T18:00:00.000Z")).rejects.toEqual(order())
  })
})

describe("the total on the button", () => {
  it("does not place the order at another total, and says both", async () => {
    fee = 0.05
    const result = await press()
    expect(result).toEqual({ ok: false, outcome: "stopped", message: "Your total changed from $112.99 to $118.64. Check it, then place your order." })
    // Not even a payment was opened: one that is left behind holds the cashtag.
    expect(sent.at(-1)).toBe("pricing")
    expect(cart.payment_collection).toBeUndefined()
    expect(revalidateTag).toHaveBeenCalledWith("carts")
    // The page shows the new total now, and the next press agrees to it.
    await expect(press({}, 118.64)).rejects.toEqual(order())
  })

  it("is drawn on the page also when the cart held everything already but the tick", async () => {
    await save()
    fee = 0.05
    jest.mocked(revalidateTag).mockClear()
    before.pricing = () => expect(revalidateTag).toHaveBeenCalledWith("carts")
    expect(await press()).toMatchObject({ outcome: "stopped", message: expect.stringContaining("$118.64") })
    expect(sent.slice(-2)).toEqual(["age", "pricing"])
  })

  it("notices a delivery price that came with the address", async () => {
    await save({ shipping_option_id: "so_express" })
    expect(await press({ shipping_option_id: "so_express" })).toMatchObject({ outcome: "stopped", message: expect.stringContaining("$125.00") })
    expect(sent).not.toContain("complete")
  })

  it("compares whole cents", async () => {
    await expect(press({}, 112.990000001)).rejects.toEqual(order())
  })

  it("is named when the page had nothing to pay and so offered no method", async () => {
    expect(await press({ provider_id: "" }, 0)).toEqual({ ok: false, outcome: "stopped", message: "Your total changed from $0.00 to $112.99. Check it, then place your order." })
    expect(sent).not.toContain("pricing")
  })

  it("is compared again once the payment is open: a price can move in between", async () => {
    before.session = () => { fee = 0.05 }
    expect(await press()).toMatchObject({ outcome: "stopped", message: expect.stringContaining("$118.64") })
    expect(sent.at(-1)).toBe("session")
  })
})

describe("the delivery method", () => {
  it("stops beside the choice when the address has no such delivery, and has the choices read again", async () => {
    await save({ shipping_option_id: "", attested: "" })
    jest.mocked(revalidateTag).mockClear()
    trouble.delivery = [refusal("Shipping Options are invalid for cart.")]
    expect(await press()).toMatchObject({
      outcome: "stopped",
      errors: { shipping_option_id: "That delivery option isn’t available here. Choose another option." },
    })
    // They are read with the page, so the page is what must be drawn again.
    expect(revalidateTag).toHaveBeenCalledWith("carts")
    expect(sent).not.toContain("complete")
  })

  it("is put back when the new address took it away", async () => {
    await save()
    before.details = () => { cart.shipping_methods = [] }
    sent = []
    await expect(press({ "shipping_address.address_1": "9 Elm St" })).rejects.toEqual(order())
    expect(sent).toEqual([...READ, "details", "delivery", "age", ...PAY])
  })
})

describe("an answer that was lost", () => {
  it("is never called a failure or a success, and the next press gets the one order", async () => {
    before.complete = () => { cart.completed_at = "now"; throw lost() }
    expect(await press()).toEqual({ ok: false, outcome: "unknown", message: ORDER_UNCONFIRMED })
    before = {}
    sent = []
    // The order went through: nothing is written to that cart any more.
    await expect(press({ "shipping_address.address_1": "9 Elm St" })).rejects.toEqual(order())
    expect(sent).toEqual([...READ, "complete"])
  })

  it("finds the order after the cart cookie is gone", async () => {
    cart.completed_at = "now"
    delete jar.cart
    await expect(press()).rejects.toEqual(order())
    expect(sent).toEqual([...READ, "complete"])
  })

  it.each(["details", "delivery", "age", "pricing", "collection", "session"] as const)("finds an order that lands while %s is refused", async (request) => {
    before[request] = () => { cart.completed_at = "now"; throw refusal("This cart is already completed") }
    await expect(press()).rejects.toEqual(order())
  })

  it("says that nothing was ordered when the cart cannot be read or a save is lost", async () => {
    trouble.read = [lost(), lost()]
    expect(await press()).toEqual({ ok: false, outcome: "stopped", message: "We could not save your details. Check your connection and try again." })
    trouble = { details: [lost()] }
    expect(await press()).toMatchObject({ outcome: "stopped" })
    expect(sent).not.toContain("complete")
    // The same press again saves what got lost.
    await expect(press()).rejects.toEqual(order())
  })
})

describe("a cart that is not this browser's any more", () => {
  it.each([["cart_2"], [undefined]])("writes nothing when the cookie says %s, and draws the page again with the cart of now", async (cookie) => {
    jar.cart = cookie
    expect(await press()).toEqual({ ok: false, outcome: "stopped", message: "Your cart changed. Check it, then place your order." })
    // Without this the page keeps the old cart, and every further press ends here again.
    expect(revalidateTag).toHaveBeenCalledWith("carts")
    expect(await save()).toEqual({ ok: false, message: "Your cart changed. Please try again." })
    expect(sent).toEqual([...READ, "read"])
  })

  it("orders no other goods than those on the page, even when they cost the same", async () => {
    cart.items = [{ variant_id: "variant_eighth", quantity: 2 }]
    expect(await press({}, 112.99, "variant_eighth:1 variant_gram:1")).toEqual({ ok: false, outcome: "stopped", message: "Your cart changed. Check it, then place your order." })
    expect(revalidateTag).toHaveBeenCalledWith("carts")
    expect(sent).toEqual([...READ])
    await expect(press({}, 112.99, "variant_eighth:2")).rejects.toEqual(order())
  })

  it("is not named by its id when it is gone", async () => {
    const gone = () => refusal("Cart with id 'cart_1' not found", 404)
    trouble = { read: [gone(), gone()] }
    expect(await press()).toEqual({ ok: false, outcome: "stopped", message: "Your cart changed. Check it, then place your order." })
    expect(sent).toEqual(["read", "state", "read"])
    // And the page is drawn again without it.
    expect(revalidateTag).toHaveBeenCalledWith("carts")
  })

  it("does not draw the page again because a read failed", async () => {
    trouble = { read: [lost(), refusal("Internal Server Error", 500)] }
    expect(await press()).toMatchObject({ outcome: "stopped" })
    expect(revalidateTag).not.toHaveBeenCalled()
  })

  it("keeps the cart that was started since, when an old form finds the order it placed", async () => {
    cart.completed_at = "now"
    // That one is at the main store by now, which is remembered as well.
    Object.assign(jar, { cart: "cart_2", handed: "cart_2" })
    await expect(press()).rejects.toEqual(order())
    expect(jar).toEqual({ cart: "cart_2", handed: "cart_2" })
  })
})

describe("the 21+ record", () => {
  it("goes when the tick is taken away", async () => {
    await save()
    expect(await save({ attested: "" })).toEqual({ ok: true })
    expect(store.update).toHaveBeenLastCalledWith("cart_1", { metadata: { age_verification: "" } }, {}, {})
    expect(cart.metadata).toEqual({})
    sent = []
    await save({ attested: "" })
    expect(sent).toEqual(["read"])
  })

  // The payment step of this cart can be open in another tab. Money that has moved would get no order without the record.
  it.each([
    ["stays", "pp_crypto_default", "pending"],
    ["stays", "pp_octopay_native", "authorized"],
    ["goes", "pp_crypto_default", "canceled"],
    ["goes", "pp_cashapp_default", "pending"],
  ])("%s without the tick while the payment with %s is %s", async (what, provider_id, status) => {
    await save()
    cart.payment_collection = { id: "paycol_1", payment_sessions: [{ provider_id, status, amount: 112.99 }] }
    expect(await save({ attested: "" })).toEqual({ ok: true })
    expect(cart.metadata!.age_verification ? "stays" : "goes").toBe(what)
  })

  it("of before 2026-12-25 held a date of birth: a tick puts a new one in its place, and a form without a tick takes it away", async () => {
    const old = { age_verification: { attested_at: "2026-12-01T10:00:00.000Z", dob: "1990-01-01" } }
    cart.metadata = old
    await save()
    expect(cart.metadata).toEqual({ age_verification: { attested_at: expect.stringMatching(/^tick/), body: { attested: true } } })
    cart.metadata = old
    await save({ attested: "" })
    expect(cart.metadata).toEqual({})
  })
})

describe("a sign-in that ran out", () => {
  it("is told apart from every other refusal, in a press and in a save", async () => {
    // The backend's words (workflows/store-carts/customer-binding.ts).
    trouble.details = [reviewed("Sign in to update this cart"), reviewed("Sign in to update this cart")]
    expect(await press()).toEqual({ ok: false, outcome: "stopped", message: "", signIn: true })
    expect(await save()).toEqual({ ok: false, message: "", signIn: true })
    expect(sent).not.toContain("complete")
  })
})

describe("what the backend refuses", () => {
  it("keeps the text of the refused order", async () => {
    trouble.complete = [reviewed("You have unpaid Cash App orders. Please pay or cancel them first.")]
    expect(await press()).toEqual({ ok: false, outcome: "refused", message: "You have unpaid Cash App orders. Please pay or cancel them first." })
  })

  it("keeps the text of the refused payment and starts no order", async () => {
    trouble.session = [reviewed("The sizes in your cart add up to more than we have of Blue Dream. Please lower a quantity or remove one, and try again.")]
    expect(await press()).toMatchObject({ outcome: "stopped", message: expect.stringContaining("Blue Dream") })
    expect(sent).not.toContain("complete")
  })

  it.each(["cashtag", "reference", "amount", "pay_url"])("places no Cash App order without its %s: it could not be paid", async (key) => {
    delete sessionData[key]
    expect(await press()).toMatchObject({ outcome: "stopped", message: "This payment method is not available right now. Please choose another one." })
    expect(sent).not.toContain("complete")
  })
})

describe("Main Store, paid on the main store", () => {
  const send = (change: Record<string, string> = {}, shownTotal?: number) => press({ provider_id: "pp_octopay_forward", ...change }, shownTotal)

  it("gets the whole form first, then the cart, and places no order here", async () => {
    expect(await send()).toEqual({ ok: true, url: "https://main.example/pay/t_1" })
    expect(sent).toEqual([...READ, "details", "delivery", "age", "pricing", "handover"])
    expect(cart.completed_at).toBeNull()
    // The browser keeps its cart, because the shopper may come back without having paid, and knows which one it handed over.
    expect(jar).toEqual({ cart: "cart_1", handed: "cart_1" })
  })

  it("does not get a cart that still carries the Cash App fee", async () => {
    fee = 0.05
    cart.priced = "pp_cashapp_default"
    expect(await send()).toMatchObject({ ok: true })
    expect(cart.priced).toBeNull()
  })

  it("does not get the cart at another total than the one on the button", async () => {
    expect(await send({}, 118.64)).toMatchObject({ outcome: "stopped", message: "Your total changed from $118.64 to $112.99. Check it, then place your order." })
    expect(sent).not.toContain("handover")
  })

  it("is left out when nothing is to be paid", async () => {
    cart.credit = 200
    await expect(send({}, 0)).rejects.toEqual(order())
    expect(sent).not.toContain("handover")
  })

  // The browser can keep the form from before the payment, in another tab for example.
  it.each(["pp_octopay_forward", "pp_cashapp_default"])("is not ordered a second time with %s once it is paid", async (provider_id) => {
    state = "paid"
    expect(await press({ provider_id })).toEqual({ ok: true, url: "/checkout/return" })
    // That page asks about this cart.
    expect(jar.handed).toBe("cart_1")
    // What is known about it stays known.
    jar.handed = "cart_1~line_a:2"
    delete jar.cart
    expect(await press({ provider_id })).toEqual({ ok: true, url: "/checkout/return" })
    expect(sent).toEqual([...READ, ...READ])
    expect(jar.handed).toBe("cart_1~line_a:2")
  })

  it("leaves the other methods open while it is not paid, or while nobody can say", async () => {
    for (const answered of ["pending", "failed", "none", "something new"]) {
      state = answered
      cart.completed_at = null
      jar.cart = "cart_1"
      await expect(press()).rejects.toEqual(order())
    }
    // A store without the plugin has no such route.
    trouble.state = [refusal("Cannot POST /store/forward-checkout/status", 404)]
    cart.completed_at = null
    jar.cart = "cart_1"
    await expect(press()).rejects.toEqual(order())
  })

  // The backend closes the page on the main store before it lets another method be used, and refuses while it cannot
  // (lib/octopay/hand-over.ts there). What this press knows about that page is not enough to stop it here.
  it.each([
    ["pending", "session", "stopped"],
    ["pending", "complete", "refused"],
    ["something new", "session", "stopped"],
    ["something new", "complete", "refused"],
  ] as const)("shows the backend's words while the cart may still be paid there (%s, refused at %s)", async (answered, request, outcome) => {
    const message = "A payment for this cart is still being finished. Wait a few minutes, then try again."
    state = answered
    trouble[request] = [reviewed(message)]
    expect(await press()).toEqual({ ok: false, outcome, message })
    expect(cart.completed_at).toBeNull()
  })

  it("shows the backend's words for a refusal, and asks to try again after an outage", async () => {
    trouble.handover = [reviewed("Main Store cannot take this cart.", 409)]
    expect(await send()).toEqual({ ok: false, outcome: "stopped", message: "Main Store cannot take this cart." })
    for (const error of [lost(), refusal("Service Unavailable", 503)]) {
      trouble.handover = [error]
      expect(await send()).toEqual({ ok: false, outcome: "stopped", message: "Payment page didn’t open. Check your connection and try again." })
    }
    expect(jar.handed).toBeUndefined()
  })

  it.each([
    [{ object: "checkout_forward", url: "http://main.example/pay" }],
    [{ object: "checkout_forward", url: "https://user:word@main.example/pay" }],
    [{ object: "checkout_forward", url: "javascript:alert(1)" }],
    [{ object: "checkout_forward" }],
    [{ object: "something_else", url: "https://main.example/pay" }],
    [{}],
  ])("sends nobody to %p", async (answer) => {
    page = answer
    expect(await send()).toMatchObject({ outcome: "stopped", message: "This payment method is not available right now. Please choose another one." })
  })
})

describe("back from Main Store's page", () => {
  it("a paid cart is an order on the main store, so this browser lets go of it", async () => {
    jar.handed = "cart_1~line_a:1"
    state = "paid"
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
    expect(sdk.client.fetch).toHaveBeenCalledWith("/store/forward-checkout/status", expect.objectContaining({ body: { cart_id: "cart_1" }, cache: "no-store" }))
    expect(jar.cart).toBeUndefined()
    expect(revalidateTag).toHaveBeenCalledWith("carts")
    // There is nothing left to ask about.
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "gone" })
    expect(sent).toEqual(["state", "read"])
  })

  it("waits for the answer longer than a press, which can do without it", async () => {
    const timeout = jest.spyOn(AbortSignal, "timeout")
    await checkMainStoreOrder("us")
    expect(timeout.mock.calls).toEqual([[10_000]])
    timeout.mockClear()
    await expect(press()).rejects.toEqual(order())
    expect(timeout.mock.calls).toEqual([[2000]])
    timeout.mockRestore()
  })

  it("asks about the cart that was handed over, and keeps the one that was started since", async () => {
    Object.assign(jar, { cart: "cart_2", handed: "cart_1" })
    state = "paid"
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
    expect(sdk.client.fetch).toHaveBeenCalledWith("/store/forward-checkout/status", expect.objectContaining({ body: { cart_id: "cart_1" } }))
    expect(jar).toEqual({ cart: "cart_2" })
    expect(sent).toEqual(["state"])
  })

  it("does not speak of a failed payment to somebody who never sent this cart there", async () => {
    // The cart before was paid, and its mark is gone.
    state = "none"
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "gone" })
    // The plugin's words for a cart without an email, and those of a backend without the plugin.
    trouble.state = [refusal("cart_proof", 409), refusal("Not Found", 404)]
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "gone" })
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "gone" })
    expect(jar.cart).toBe("cart_1")
  })

  // The mark is a cookie, so it can be missing in a browser that did pay.
  it("does not call it gone either when nobody could say how it stands", async () => {
    trouble.state = [lost()]
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: null })
    for (const answered of ["pending", "failed"]) {
      state = answered
      await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: answered })
    }
    expect(jar.cart).toBe("cart_1")
  })

  it("belongs to the account that sent it there: a customer whose sign-in ran out has to sign in to hear of it", async () => {
    Object.assign(cart, { customer: { id: "cus_ana" } })
    expect(await press({ provider_id: "pp_octopay_forward" })).toMatchObject({ ok: true })
    const mark = jar.handed
    trouble.state = [refusal("cart_proof", 409)]
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "signed-out" })
    expect(jar).toEqual({ cart: "cart_1", handed: mark })
  })

  // The plugin gives one and the same answer for every doubt about whose cart it is, its own trouble included.
  it.each([
    ["a guest", "cart_1~line_a:1", () => null],
    ["somebody who is signed in", "cart_1~account~line_a:1", () => ({ id: "cus_ana" })],
    ["somebody of whom the backend does not say that", "cart_1~account~line_a:1", () => refusal("no", 503)],
  ])("does not send %s to the sign-in: that would not help", async (_who, mark, who) => {
    jar.handed = mark
    account = who()
    trouble.state = [refusal("cart_proof", 409)]
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: null })
    expect(jar).toEqual({ cart: "cart_1", handed: mark })
  })

  it("says nothing either way while another request of the same customer is still running", async () => {
    const busy = () => refusal("The request conflicted with another request. You may retry the request with the provided Idempotency-Key.", 409)
    trouble.state = [busy(), busy()]
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: null })
    jar.handed = "cart_1~account~line_a:1"
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: null })
    expect(jar.cart).toBe("cart_1")
  })

  it.each(["pending", "failed", "none"])("keeps the cart while the payment is %s", async (answered) => {
    jar.handed = "cart_1"
    state = answered
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: answered })
    expect(jar.cart).toBe("cart_1")
    expect(revalidateTag).not.toHaveBeenCalled()
  })

  it("says nothing about a payment it cannot read, and keeps the cart", async () => {
    jar.handed = "cart_1"
    state = "something new"
    // The last one: the plugin was switched off after this cart had gone there.
    trouble.state = [undefined, lost(), refusal("no", 429), refusal("no", 503), refusal("Not Found", 404)]
    for (let turn = 0; turn < 5; turn++) await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: null })
    expect(sent.filter((request) => request === "state")).toHaveLength(5)
    expect(jar).toEqual({ cart: "cart_1", handed: "cart_1" })
  })
})

// The payment page stays open for a while, and the shop does too.
describe("what was put into the cart after it was handed over", () => {
  const line = (id: string, quantity: number) => ({ id: `line_${id}`, variant_id: `var_${id}`, quantity })
  const added = () => store.createLineItem.mock.calls.map(([id, { variant_id, quantity }]) => [id, variant_id, quantity])
  const paidWith = async (...items: object[]) => {
    cart.items = [line("a", 2), line("b", 1)]
    expect(await press({ provider_id: "pp_octopay_forward" }, 112.99, "var_a:2 var_b:1")).toMatchObject({ ok: true })
    cart.items = items
    state = "paid"
  }
  beforeEach(() => {
    jest.mocked(getRegion).mockResolvedValue({ id: "reg_us" } as never)
    store.create.mockReset().mockResolvedValue({ cart: { id: "cart_2", region_id: "reg_us" } })
    store.createLineItem.mockReset().mockResolvedValue({})
  })

  it("was not paid, so it moves to a cart of its own", async () => {
    await paidWith(line("a", 3), line("b", 1), line("c", 4))
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
    expect(added()).toEqual([["cart_2", "var_a", 1], ["cart_2", "var_c", 4]])
    expect(store.create).toHaveBeenCalledTimes(1)
    expect(jar).toEqual({ cart: "cart_2" })
  })

  it("moves for a customer too: whose cart it is stands in the mark beside the lines", async () => {
    Object.assign(cart, { customer: { id: "cus_ana" } })
    await paidWith(line("a", 3), line("b", 1))
    expect(jar.handed).toBe("cart_1~account~line_a:2~line_b:1")
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
    expect(added()).toEqual([["cart_2", "var_a", 1]])
    expect(jar).toEqual({ cart: "cart_2" })
  })

  it("is nothing when the cart is as it was, or smaller", async () => {
    await paidWith(line("a", 1), line("b", 1))
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
    expect(store.create).not.toHaveBeenCalled()
    expect(jar.cart).toBeUndefined()
  })

  it("moves without a size that cannot be sold any more, and the shopper is told", async () => {
    await paidWith(line("c", 1), line("d", 1))
    store.createLineItem.mockRejectedValueOnce(refusal("Some variant does not have the required inventory"))
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid", added: "short" })
    expect(added()).toEqual([["cart_2", "var_c", 1], ["cart_2", "var_d", 1]])
    expect(jar).toEqual({ cart: "cart_2" })
  })

  const HANDED = { cart: "cart_1", handed: "cart_1~line_a:2~line_b:1" }

  it("stays where it is while the cart cannot be read, and the next look sorts it out", async () => {
    await paidWith(line("c", 1))
    trouble.read = [lost()]
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid", added: "waiting" })
    expect(jar).toEqual(HANDED)
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
    expect(jar).toEqual({ cart: "cart_2" })
  })

  // Half of it in the new cart and the rest nowhere: the shopper would not find out.
  it.each([
    ["a new cart", "create", 0],
    ["the second size", "createLineItem", 1],
  ] as const)("stays whole when %s cannot be had just now, and all of it moves on the next try", async (_what, step, after) => {
    for (const trouble of [lost(), refusal("Too many requests", 429), refusal("Cart is busy", 409), refusal("Bad gateway", 502)]) {
      Object.assign(jar, HANDED)
      await paidWith(line("a", 2), line("c", 1), line("d", 3))
      store.create.mockReset().mockResolvedValue({ cart: { id: "cart_2", region_id: "reg_us" } })
      store.createLineItem.mockReset().mockResolvedValue({})
      for (let turn = 0; turn < after; turn++) store[step].mockResolvedValueOnce({})
      store[step].mockRejectedValueOnce(trouble)
      await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid", added: "waiting" })
      expect(jar).toEqual(HANDED)
      store.create.mockResolvedValue({ cart: { id: "cart_3", region_id: "reg_us" } })
      store.createLineItem.mockClear()
      await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
      expect(added()).toEqual([["cart_3", "var_c", 1], ["cart_3", "var_d", 3]])
      expect(jar).toEqual({ cart: "cart_3" })
    }
  })

  it("is not taken from another cart, which was started since", async () => {
    await paidWith(line("a", 2), line("b", 1))
    jar.cart = "cart_2"
    second = [line("c", 1)]
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
    expect(added()).toEqual([])
    expect(jar).toEqual({ cart: "cart_2" })
  })

  it.each([["another browser of the account paid", undefined], ["the press found it paid", "cart_1"], ["its lines are missing", "cart_1~account"]])("cannot be told apart in a browser that did not send the cart there (%s), and the shopper hears that", async (_why, mark) => {
    await paidWith(line("a", 2), line("c", 1))
    jar.handed = mark
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid", added: "unknown" })
    expect(store.create).not.toHaveBeenCalled()
    expect(jar).toEqual({})
    // Nothing of this browser was in that cart.
    Object.assign(jar, { cart: "cart_2", handed: "cart_1" })
    await expect(checkMainStoreOrder("us")).resolves.toEqual({ state: "paid" })
  })

  // The backend takes a deal and an earlier order into no cart that is paid. This browser can still hold one: not everybody comes back.
  describe("is followed by a deal or by an earlier order", () => {
    const deal = { countryCode: "us", dealId: "deal_1", variationIndex: 0, selections: [{ product_id: "prod_x", quantity: 4 }] }
    const ORDERED = "This cart was ordered already. Check your email for the order."
    const unlessPaid = (answer: object) => async (cart_id: string | null) => {
      if (cart_id === "cart_1") throw reviewed(ORDERED)
      return answer
    }

    const TOLD = "Your earlier cart is paid and ordered. Check your email for the order."

    it("which goes to the new cart as well, after it", async () => {
      await paidWith(line("a", 2), line("b", 1), line("c", 1))
      bundles.mockImplementation(unlessPaid({ bundle: { total_cents: 9500, savings_cents: 500, title: "Mix & Match" } }))
      await expect(addBundleToBag(deal)).resolves.toMatchObject({ ok: true, total_cents: 9500, notice: TOLD })
      expect(added()).toEqual([["cart_2", "var_c", 1]])
      expect(bundles.mock.calls.map(([id]) => id)).toEqual(["cart_1", "cart_2"])
      expect(jar).toEqual({ cart: "cart_2" })

      Object.assign(jar, HANDED)
      again.mockImplementation(async (cart_id) => (cart_id === "cart_1" ? { ok: false, status: 404, message: "Cart not found" } : { ok: true, cart_id }))
      await expect(reorderAction("order_1")).resolves.toMatchObject({ ok: true, cart_id: "cart_2", notice: TOLD })
      expect(again.mock.calls).toEqual([["cart_1"], ["cart_2"]])
      expect(jar).toEqual({ cart: "cart_2" })
    })

    it("which starts a new cart when there was nothing else", async () => {
      await paidWith(line("a", 2), line("b", 1))
      again.mockImplementation(async (cart_id) => (cart_id === "cart_1" ? { ok: false, status: 404, message: "Cart not found" } : { ok: true, cart_id: "cart_new" }))
      await expect(reorderAction("order_1")).resolves.toMatchObject({ ok: true })
      expect(again.mock.calls).toEqual([["cart_1"], [null]])
      expect(jar).toEqual({ cart: "cart_new" })
    })

    // The press of another tab found the cart paid, and nobody has written down here what was handed over.
    it("which asks to add again what was added since when this browser cannot know it", async () => {
      Object.assign(jar, { cart: "cart_1", handed: "cart_1" })
      state = "paid"
      cart.items = [line("a", 2)]
      again.mockImplementation(async (cart_id) => (cart_id === "cart_1" ? { ok: false, status: 404, message: "Cart not found" } : { ok: true, cart_id: "cart_new" }))
      await expect(reorderAction("order_1")).resolves.toMatchObject({ ok: true, notice: `${TOLD} If you added something after paying, please add it again.` })
      expect(jar).toEqual({ cart: "cart_new" })
    })

    // This takes the place of the page after the payment, so it says what that one would have said.
    it("which says what is not sold any more, also when it was refused itself", async () => {
      const short = `${TOLD} Some of what you added since is not available any more.`
      const gone = refusal("Some variant does not have the required inventory")
      await paidWith(line("c", 1))
      store.createLineItem.mockRejectedValueOnce(gone)
      bundles.mockRejectedValueOnce(reviewed(ORDERED)).mockRejectedValueOnce(reviewed("Pick 4 units."))
      await expect(addBundleToBag(deal)).resolves.toEqual({ ok: false, message: "Pick 4 units.", notice: short })

      Object.assign(jar, HANDED)
      store.createLineItem.mockRejectedValueOnce(gone)
      again.mockResolvedValueOnce({ ok: false, status: 404, message: "Cart not found" })
      await expect(reorderAction("order_1")).resolves.toMatchObject({ ok: true, notice: short })

      Object.assign(jar, HANDED)
      store.createLineItem.mockRejectedValueOnce(gone)
      again.mockResolvedValue({ ok: false, status: 404, message: "Order not found" })
      await expect(reorderAction("order_1")).resolves.toEqual({ ok: false, status: 404, message: "Order not found", notice: short })
    })

    it("which leaves everything where it is when nobody can say whether that cart is paid", async () => {
      await paidWith(line("c", 1))
      bundles.mockImplementation(unlessPaid({}))
      again.mockResolvedValue({ ok: false, status: 404, message: "Cart not found" })
      // The first question gets no answer, or the second one does not.
      for (const answers of [[lost()], [undefined, lost()]]) {
        trouble.state = [...answers]
        await expect(addBundleToBag(deal)).resolves.toEqual({ ok: false, message: ORDERED })
        trouble.state = [...answers]
        await expect(reorderAction("order_1")).resolves.toEqual({ ok: false, status: 503, message: "We couldn’t move your items. Check your cart." })
      }
      expect(bundles).toHaveBeenCalledTimes(2)
      expect(again).toHaveBeenCalledTimes(2)
      expect(store.create).not.toHaveBeenCalled()
      expect(jar).toEqual(HANDED)
    })

    it("which waits when what was added since cannot be moved just now: a new cart would leave it behind", async () => {
      await paidWith(line("c", 1))
      bundles.mockImplementation(unlessPaid({}))
      again.mockResolvedValue({ ok: false, status: 404, message: "Cart not found" })
      store.create.mockRejectedValue(lost())
      await expect(addBundleToBag(deal)).resolves.toEqual({ ok: false, message: ORDERED })
      await expect(reorderAction("order_1")).resolves.toEqual({ ok: false, status: 503, message: "We couldn’t move your items. Check your cart." })
      expect(bundles).toHaveBeenCalledTimes(1)
      expect(again).toHaveBeenCalledTimes(1)
      expect(jar).toEqual(HANDED)
    })

    // Usually a cookie that outlived its cart. But the cart can also be ordered or paid in another browser, with more in it by now, or be the
    // one of a guest that a sign-in did not take along, and here nobody knows. The plugin says nothing either when it cannot find out whose cart it is.
    const NOT_USED = "Your earlier cart could not be used. If you ordered it, the order is in your email. If not, please add its items again."
    it.each([["was not at Main Store from here", false], ["is one about which the plugin says nothing", true]])("which starts a new cart at once when the old one %s, and says that the old one could not be used", async (_which, handed) => {
      if (handed) await paidWith(line("a", 2), line("b", 1), line("c", 1))
      else Object.assign(jar, { cart: "cart_1" })
      if (handed) trouble.state = [Object.assign(new Error("conflict"), { status: 409 })]
      sent.length = 0
      again.mockImplementation(async (cart_id) => (cart_id ? { ok: false, status: 404, message: "Cart not found" } : { ok: true, cart_id: "cart_new" }))
      await expect(reorderAction("order_1")).resolves.toEqual({ ok: true, cart_id: "cart_new", notice: NOT_USED })
      expect(again.mock.calls).toEqual([["cart_1"], [null]])
      expect(sent.filter((request) => request === "state")).toHaveLength(handed ? 1 : 0)
      expect(jar.cart).toBe("cart_new")
    })

    // The backend makes no cart for nothing. The old one may work for all that is known: it can belong to the guest that they were before the sign-in.
    it("which adds nothing, because nothing of that order is sold any more: the cart stays, and nobody says anything about it", async () => {
      Object.assign(jar, { cart: "cart_1" })
      again.mockImplementation(async (cart_id) => (cart_id ? { ok: false, status: 404, message: "Cart not found" } : { ok: true, cart_id: "" }))
      await expect(reorderAction("order_1")).resolves.toEqual({ ok: true, cart_id: "" })
      expect(jar.cart).toBe("cart_1")
    })

    it("which is not there: that says nothing about the cart", async () => {
      Object.assign(jar, { cart: "cart_1" })
      again.mockResolvedValue({ ok: false, status: 404, message: "Order not found" })
      await expect(reorderAction("order_1")).resolves.toEqual({ ok: false, status: 404, message: "Order not found" })
      expect(jar).toEqual({ cart: "cart_1" })
    })

    it("which was refused for another reason: nothing is tried twice", async () => {
      await paidWith(line("c", 1))
      state = "pending"
      bundles.mockRejectedValue(reviewed("Pick 4 units."))
      await expect(addBundleToBag(deal)).resolves.toEqual({ ok: false, message: "Pick 4 units." })
      expect(bundles).toHaveBeenCalledTimes(1)
      expect(jar).toEqual(HANDED)
    })
  })

  // The backend has ended the payment there before it added the deal. The plugin gives no answer about a guest's cart with a deal in it,
  // so the page after the payment would ask a guest to sign in.
  it("ends with a deal: nothing of the cart is at Main Store after that", async () => {
    await paidWith(line("a", 2), line("b", 1))
    state = "none"
    await expect(addBundleToBag({ countryCode: "us", dealId: "deal_1", variationIndex: 0, selections: [] })).resolves.toMatchObject({ ok: true })
    expect(jar).toEqual({ cart: "cart_1" })
    // The mark of another cart says something about that one.
    jar.handed = "cart_0"
    await addBundleToBag({ countryCode: "us", dealId: "deal_1", variationIndex: 0, selections: [] })
    expect(jar.handed).toBe("cart_0")
  })
})

describe("a payment method with a step of its own", () => {
  it("is prepared, and no order is placed", async () => {
    expect(await press({ provider_id: "pp_crypto_default" })).toEqual({ ok: true })
    expect(sent.slice(-3)).toEqual(["pricing", "collection", "session"])
  })

  it("keeps the quote that is open already", async () => {
    await press({ provider_id: "pp_crypto_default" })
    sent = []
    expect(await press({ provider_id: "pp_crypto_default" })).toEqual({ ok: true })
    expect(sent).toEqual([...READ, "age"])
  })

  it("only prices the cart for a card of this store, which opens its own payment", async () => {
    expect(await press({ provider_id: "pp_octopay_native" })).toEqual({ ok: true })
    expect(sent.slice(-1)).toEqual(["pricing"])
    expect(cart.priced).toBe("pp_octopay_native")
  })
})

describe("a payment that is open already", () => {
  const worn = () => reviewed("The price for this payment method changed. Please choose your payment method again.")

  it("is kept: a press whose answer was lost may be placing the order with it", async () => {
    before.complete = () => { throw lost() }
    expect(await press()).toMatchObject({ outcome: "unknown" })
    before = {}
    sent = []
    await expect(press()).rejects.toEqual(order())
    expect(sent).toEqual([...READ, "age", "complete"])
  })

  it("is replaced when the backend refuses it, and the order gets one more try in the same press", async () => {
    trouble.complete = [worn(), worn()]
    expect(await press()).toMatchObject({ outcome: "refused" })
    sent = []
    await expect(press()).rejects.toEqual(order())
    expect(sent).toEqual([...READ, "age", "complete", "pricing", "session", "complete"])
  })

  it("does not place the order when the new payment comes to another total", async () => {
    trouble.complete = [worn(), worn()]
    await press()
    fee = 0.05
    expect(await press()).toMatchObject({ outcome: "stopped", message: expect.stringContaining("$118.64") })
    expect(cart.completed_at).toBeNull()
  })

  it("gets one more try and not two, and none after an answer that was lost", async () => {
    trouble.complete = [worn(), worn(), worn()]
    await press()
    sent = []
    expect(await press()).toMatchObject({ outcome: "refused" })
    expect(sent.filter((request) => request === "complete")).toHaveLength(2)
    trouble.complete = [lost()]
    sent = []
    expect(await press()).toMatchObject({ outcome: "unknown" })
    expect(sent).toEqual([...READ, "age", "complete"])
  })
})

describe("saving while the shopper goes on", () => {
  it("saves only the parts that are complete", async () => {
    expect(await save({ "shipping_address.address_1": "", attested: "" })).toEqual({ ok: true })
    expect(sent).toEqual(["read", "delivery"])
    expect(cart.email).toBeNull()
  })

  it("writes one after the other and nothing twice", async () => {
    expect(await save()).toEqual({ ok: true })
    expect(await save()).toEqual({ ok: true })
    expect(sent).toEqual(["read", "details", "delivery", "age", "read"])
  })

  it("does not write an email again that the backend keeps in lower case", async () => {
    await save()
    sent = []
    await save({ email: "Ana@Example.com", "shipping_address.province": "CA" })
    expect(sent).toEqual(["read"])
  })

  it("never opens a payment and never places an order", async () => {
    await save()
    expect(sent).not.toEqual(expect.arrayContaining(["pricing"]))
    expect(sent).not.toEqual(expect.arrayContaining(["complete"]))
  })

  it("leaves a cart alone that is an order already", async () => {
    cart.completed_at = "now"
    expect(await save()).toMatchObject({ ok: false })
    expect(sent).toEqual(["read"])
  })

  it("names the field the backend refuses, and says nothing about the rest", async () => {
    trouble.delivery = [refusal("Shipping Options are invalid for cart.")]
    expect(await save()).toEqual({ ok: false, message: "", errors: { shipping_option_id: expect.stringContaining("isn’t available here") } })
  })

  it("says why a cart of a removed account cannot go on", async () => {
    trouble.details = [reviewed("This customer data has been removed. Please start a new cart without the removed account.")]
    expect(await save()).toEqual({ ok: false, message: "This customer data has been removed. Please start a new cart without the removed account." })
  })

  it("does not throw when the connection is lost", async () => {
    trouble.read = [lost()]
    expect(await save()).toEqual({ ok: false, message: "We could not save your details. Check your connection and try again." })
  })
})

describe("a promotion code", () => {
  it("is answered with the codes the cart holds now, so one that changed nothing can be named", async () => {
    store.update.mockResolvedValueOnce({ cart: { id: "cart_1", promotions: [{ code: "FIRE20" }, { code: null }] } })
    expect(await applyPromotions(["FIRE20", "SHIPFREE"])).toEqual({ ok: true, data: ["FIRE20"] })
    expect(store.update).toHaveBeenCalledWith("cart_1", { promo_codes: ["FIRE20", "SHIPFREE"] }, {}, {})
    expect(revalidateTag).toHaveBeenCalledWith("carts")
  })

  it("keeps the backend's words for a code it does not know", async () => {
    store.update.mockRejectedValueOnce(refusal("The promotion code NOPE is invalid"))
    expect(await applyPromotions(["NOPE"])).toEqual({ ok: false, message: "The promotion code NOPE is invalid" })
  })
})

const retryBinding = jest.fn(async () => true)
jest.mock("../friends", () => ({ bindFriend: () => retryBinding() }))

it("retries invitation binding before opening payment without blocking checkout", async () => {
  retryBinding.mockReset().mockRejectedValue(new Error("temporary"))
  let attempted = false
  before.session = () => { attempted = retryBinding.mock.calls.length > 0 }
  await expect(press()).rejects.toEqual(order())
  expect(attempted).toBe(true)
})
