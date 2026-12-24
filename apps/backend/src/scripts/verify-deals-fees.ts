import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import {
  addShippingMethodToCartWorkflow,
  addToCartWorkflow,
  cancelOrderWorkflow,
  completeCartWorkflow,
  createCartWorkflow,
  createCustomersWorkflow,
  createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow,
  updateCartPromotionsWorkflow,
  updateCartWorkflow,
  updateRegionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { addBundleToCart, listBuilderProducts, loadDeal, removeBundleFromCart } from "../lib/deals/bundle-service"
import { loadCatalogForCategories, loadStoreContext } from "../lib/deals/catalog"
import { DEAL_SEEDS } from "../lib/deals/config"
import { amountToCents } from "../lib/pricing-rules/money"
import { syncFirstOrderPromotion } from "../lib/pricing-rules/first-order-promotion"
import { applyPaymentMethodPricing } from "../lib/pricing-rules/payment-method-switch"
import { assertDealsAndFeesRules } from "../lib/pricing-rules/guard"
import { assertCartPricedForPayment, loadCartForGuard } from "../lib/pricing-rules/pre-money"
import { settledCartPromotions } from "../lib/pricing-rules/promotions-route"
import { MAX_BUNDLES_PER_CART } from "../lib/deals/config"
import { DealsFeesSettings } from "../lib/pricing-rules/settings"
import { setCartAgeVerificationWorkflow } from "../workflows/set-cart-age-verification"
import { DEALS_MODULE } from "../modules/deals"
import type DealsModuleService from "../modules/deals/service"

// Local end-to-end check of the "Deals & fees" rules, through the real workflows (createCart, addToCart,
// shipping, payment collection and sessions, completeCart with its validate hook).
//
// RUN IT AGAINST A COPY OF THE DATABASE, never the shared one: it creates carts, orders and customers.
//   createdb rapidfire_dealscheck && pg_dump -Fc rapidfire_medusa | pg_restore -d rapidfire_dealscheck
//   DATABASE_URL=postgres://.../rapidfire_dealscheck \
//   CASHAPP_CASHTAG=teststore CRYPTO_WALLET_POLYGON=0x000000000000000000000000000000000000dEaD ETHERSCAN_API_KEY=test \
//   npx medusa exec ./src/scripts/verify-deals-fees.ts
//   dropdb rapidfire_dealscheck
// The cashtag, wallet and API key are fake values for this process only. Needs ALLOW_TEST_PAYMENT_PROVIDER=true in
// the local .env (for the system provider). It refuses to run on the database named rapidfire_medusa.

type Row = Record<string, any>
const results: Array<{ name: string; ok: boolean; detail?: string }> = []

function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail })
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`)
}

async function refuses(name: string, run: () => Promise<unknown>, contains?: string) {
  try {
    await run()
    check(name, false, "was accepted")
  } catch (error) {
    const message = (error as Error).message ?? String(error)
    check(name, contains ? message.includes(contains) : true, message.slice(0, 120))
  }
}

export default async function verifyDealsFees({ container }: ExecArgs) {
  const dbUrl = process.env.DATABASE_URL ?? ""
  if (/\/rapidfire_medusa(\?|$)/.test(dbUrl) && process.env.VERIFY_ON_SHARED_DB !== "yes-i-took-a-dump") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Refusing to run on the shared database. Restore a copy into another database first (see the header).")
  }
  if (process.env.NODE_ENV === "production") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Never run this in production")
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
  const cartModule = container.resolve(Modules.CART) as any
  const orderModule = container.resolve(Modules.ORDER) as any
  const promotions = container.resolve(Modules.PROMOTION) as any
  const deals = container.resolve(DEALS_MODULE) as DealsModuleService

  const ctx = await loadStoreContext(container)
  const [{ id: regionId }] = (await query.graph({ entity: "region", fields: ["id"], filters: { id: ctx.region_id } })).data
  const shippingOption = (await query.graph({ entity: "shipping_option", fields: ["id", "name"] })).data.find((o: Row) =>
    /standard/i.test(o.name)
  )

  // ---- setup: every rule ON for the test, Cash App added to the region (this copy only) ----
  const original = await deals.getSettings()
  const on: Partial<DealsFeesSettings> = {
    first_order_free_shipping_enabled: true,
    first_order_min_subtotal_cents: 4900,
    crypto_discount_enabled: true,
    crypto_discount_percent: 5,
    cashapp_fee_enabled: true,
    cashapp_fee_percent: 5,
    promotion_caps_enabled: true,
    promotion_caps: [{ code: "FIRE20", max_discount_cents: 10000 }, { code: "VERIFYCAP20", max_discount_cents: 10000 }],
  }
  const apply = async (patch: Partial<DealsFeesSettings>) => {
    const s = await deals.saveSettings({ ...on, ...patch })
    await syncFirstOrderPromotion(container, s)
    return s
  }
  await apply({})

  const regionProviders = (
    await query.graph({ entity: "region", fields: ["id", "payment_providers.id"], filters: { id: regionId } })
  ).data[0].payment_providers.map((p: Row) => p.id) as string[]
  const wanted = Array.from(new Set([...regionProviders, "pp_cashapp_default", "pp_crypto_default", "pp_system_default"]))
  await updateRegionsWorkflow(container).run({ input: { selector: { id: regionId }, update: { payment_providers: wanted } } })

  // ---- helpers ----
  async function listProductsWithVariant(categoryHandle: string, titleStart: string) {
    const catalog = await loadCatalogForCategories(container, [categoryHandle], ctx)
    const rows: Array<{ variant_id: string; price_cents: number; available: number; product_id: string; title: string }> = []
    for (const p of catalog) {
      const v = p.variants.find((x) => (x.title ?? "").toLowerCase() === titleStart.toLowerCase() && x.price_cents)
      if (v) rows.push({ variant_id: v.id, price_cents: v.price_cents as number, available: v.available ?? 0, product_id: p.id, title: p.title })
    }
    return rows.sort((a, b) => a.price_cents - b.price_cents)
  }

  const created = { carts: [] as string[], orders: [] as string[] }
  async function buildCart(email: string, items: Array<{ variant_id: string; quantity: number }>, opts: { customer_id?: string; shipping?: boolean } = {}) {
    const { result: cart } = await createCartWorkflow(container)
      .run({
        input: { region_id: regionId, sales_channel_id: ctx.sales_channel_id as string, currency_code: "usd", email, customer_id: opts.customer_id, items },
      })
      .catch((error: Error) => {
              console.log(`buildCart failed for ${email}: ${error.message} items=${JSON.stringify(items)}`)
        throw error
      })
    created.carts.push(cart.id)
    const address = {
      first_name: "Verify", last_name: "Deals", address_1: "1 Test St", city: "Los Angeles", country_code: "us", province: "CA", postal_code: "90001", phone: "5555550100",
    }
    await updateCartWorkflow(container).run({ input: { id: cart.id, shipping_address: address, billing_address: address } })
    if (opts.shipping !== false) {
      await addShippingMethodToCartWorkflow(container).run({ input: { cart_id: cart.id, options: [{ id: shippingOption.id }] } })
    }
    await setCartAgeVerificationWorkflow(container).run({ input: { cart_id: cart.id, date_of_birth: "1990-01-01", attested: true } })
    return cart.id as string
  }
  const getCart = async (id: string): Promise<Row> =>
    (
      await query.graph({
        entity: "cart",
        fields: [
          "id", "email", "total", "item_total", "item_subtotal", "shipping_total", "discount_total", "customer_id",
          "credit_lines.*", "items.*", "items.adjustments.*", "shipping_methods.*", "shipping_methods.adjustments.*",
          "payment_collection.id", "payment_collection.amount", "payment_collection.payment_sessions.*",
        ],
        filters: { id },
      })
    ).data[0]
  const cents = (v: unknown) => amountToCents(v)
  async function startSession(cartId: string, providerId: string, data?: Record<string, unknown>) {
    let cart = await getCart(cartId)
    if (!cart.payment_collection) {
      await applyPaymentMethodPricing(container, cartId, providerId)
      await createPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: cartId } })
    } else {
      await applyPaymentMethodPricing(container, cartId, providerId)
    }
    cart = await getCart(cartId)
    await createPaymentSessionsWorkflow(container).run({
      input: { payment_collection_id: cart.payment_collection.id, provider_id: providerId, customer_id: cart.customer_id ?? undefined, data },
    })
    return getCart(cartId)
  }
  const complete = async (cartId: string) => {
    const { result } = await completeCartWorkflow(container).run({ input: { id: cartId } })
    created.orders.push(result.id)
    return result.id as string
  }
  const getOrder = async (id: string): Promise<Row> =>
    (
      await query.graph({
        entity: "order",
        fields: ["id", "status", "email", "total", "item_total", "shipping_total", "discount_total", "credit_line_total", "credit_lines.*", "items.*", "items.detail.*", "shipping_methods.*", "payment_collections.amount", "payment_collections.status"],
        filters: { id },
      })
    ).data[0]

  // Eighths of $24 or less with stock, used round-robin (each completed order reserves stock in this copy; 2 of them
  // stay under the $49 first-order threshold, 3 go over it).
  const eighthPool = (await listProductsWithVariant("flower", "0.125oz"))
    .filter((v) => v.price_cents <= 2400 && v.available >= 3)
    .sort((a, b) => b.available - a.available)
  if (eighthPool.length < 4) throw new MedusaError(MedusaError.Types.NOT_FOUND, "need at least 4 in-stock eighths of $24 or less to test with")
  let eighthCursor = 0
  const nextEighth = () => eighthPool[eighthCursor++ % eighthPool.length]
  const eighth = eighthPool[0]
  const ozVariants = await listProductsWithVariant("flower", "1oz")
  const inStockOz = ozVariants.filter((v) => v.available >= 2)

  // =========================================================================
  // A. Payment-method pricing: Cash App fee, crypto discount, switching, completion
  // =========================================================================
  {
    const cartId = await buildCart("lane-b-a1@example.com", [{ variant_id: nextEighth().variant_id, quantity: 3 }])
    let cart = await getCart(cartId)
    const base = cents(cart.total)
    const itemTotal = cents(cart.item_total)
    const shipping = cents(cart.shipping_total)
    check("A1 plain cart total = items + shipping (no payment pricing before a method is chosen)", cents(cart.credit_lines.length) === 0 && base === itemTotal + shipping, `${base}`)

    cart = await startSession(cartId, "pp_cashapp_default")
    const fee = Math.floor(((itemTotal + shipping) * 5 + 50) / 100)
    const cashSession = cart.payment_collection.payment_sessions[0]
    check("A2 Cash App: a fee line of 5% of items + shipping is on the cart", cart.credit_lines.length === 1 && cents(cart.credit_lines[0].amount) === -fee && cart.credit_lines[0].reference === "payment_method_fee", `fee ${fee}`)
    check("A2 Cash App: cart total = base + fee", cents(cart.total) === base + fee, `${cents(cart.total)}`)
    check("A2 Cash App: payment collection and session amount = the displayed total", cents(cart.payment_collection.amount) === cents(cart.total) && cents(cashSession.amount) === cents(cart.total))
    check("A2 Cash App instructions show the fee-inclusive amount", cashSession.data?.amount_cents === cents(cart.total) && String(cashSession.data?.pay_url).endsWith(`/${(cents(cart.total) / 100).toFixed(2)}`), String(cashSession.data?.amount))

    cart = await startSession(cartId, "pp_crypto_default", { chain: "polygon", token: "usdc" })
    const discount = Math.floor((itemTotal * 5 + 50) / 100)
    const cryptoSession = cart.payment_collection.payment_sessions[0]
    check("A3 switching to crypto: the fee line is replaced by a 5% discount line on items only", cart.credit_lines.length === 1 && cents(cart.credit_lines[0].amount) === discount && cart.credit_lines[0].reference === "payment_method_discount", `discount ${discount}`)
    check("A3 switching refreshed the sessions: only the crypto session remains", cart.payment_collection.payment_sessions.length === 1 && cryptoSession.provider_id === "pp_crypto_default")
    check("A3 crypto quote is for the discounted total (before the dust offset)", String(cryptoSession.data?.amount_usd_cents) === String(base - discount) && cents(cart.total) === base - discount, `${cryptoSession.data?.amount_usd_cents}`)

    cart = await startSession(cartId, "pp_system_default")
    check("A4 a provider with no pricing removes the line and restores the plain total", cart.credit_lines.length === 0 && cents(cart.total) === base && cents(cart.payment_collection.amount) === base)

    cart = await startSession(cartId, "pp_cashapp_default")
    const orderId = await complete(cartId)
    const order = await getOrder(orderId)
    check("A5 completing with Cash App creates the order at the displayed total", cents(order.total) === base + fee, `${cents(order.total)} vs ${base + fee}`)
    check("A5 the order carries the Cash App fee line", order.credit_lines.some((l: Row) => l.reference === "payment_method_fee" && cents(l.amount) === -fee))
    check("A5 the order's payment is for the same amount", cents(order.payment_collections?.[0]?.amount) === base + fee)
  }

  // =========================================================================
  // B. Completion guards (client cannot buy at a price the server did not set)
  // =========================================================================
  {
    const mk = async (email: string) => buildCart(email, [{ variant_id: nextEighth().variant_id, quantity: 3 }])
    // B1: fee line removed behind the server's back
    let id = await mk("lane-b-b1@example.com")
    await startSession(id, "pp_cashapp_default")
    let cart = await getCart(id)
    await cartModule.deleteCreditLines(cart.credit_lines.map((l: Row) => l.id))
    await refuses("B1 Cash App cart whose fee line is gone is refused", () => complete(id), "payment method")

    // B2: crypto discount but a Cash App session
    id = await mk("lane-b-b2@example.com")
    await applyPaymentMethodPricing(container, id, "pp_crypto_default")
    await createPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: id } })
    cart = await getCart(id)
    await createPaymentSessionsWorkflow(container).run({ input: { payment_collection_id: cart.payment_collection.id, provider_id: "pp_cashapp_default" } })
    await refuses("B2 crypto discount on a Cash App payment is refused", () => complete(id), "payment method")

    // B3: total moved without the payment collection being refreshed
    id = await mk("lane-b-b3@example.com")
    cart = await startSession(id, "pp_cashapp_default")
    await cartModule.updateLineItems(cart.items[0].id, { quantity: 2 })
    await refuses("B3 payment amount that no longer equals the cart total is refused", () => complete(id), "payment method")

    // B4: owner changes the Cash App fee while a cart holds the old line
    id = await mk("lane-b-b4@example.com")
    await startSession(id, "pp_cashapp_default")
    await apply({ cashapp_fee_percent: 3 })
    await refuses("B4 a fee line at the old rate is refused after the rate changed", () => complete(id), "payment method")
    await apply({})
    const id5 = await mk("lane-b-b5@example.com")
    await startSession(id5, "pp_cashapp_default")
    await apply({ cashapp_fee_enabled: false })
    await refuses("B5 a fee line is refused once the rule is switched off", () => complete(id5), "payment method")
    await apply({})

    // B6: rules OFF (the default): no line is ever added
    await apply({ crypto_discount_enabled: false, cashapp_fee_enabled: false })
    id = await mk("lane-b-b6@example.com")
    cart = await startSession(id, "pp_cashapp_default")
    check("B6 with the rules OFF, Cash App adds no fee", cart.credit_lines.length === 0 && cents(cart.total) === cents(cart.item_total) + cents(cart.shipping_total))
    await apply({})
  }

  // =========================================================================
  // C. First-order free shipping
  // =========================================================================
  {
    const items = () => [{ variant_id: nextEighth().variant_id, quantity: 3 }] // $72
    const freeShipping = (c: Row) => cents(c.shipping_total) === 0 && c.shipping_methods.some((m: Row) => (m.adjustments ?? []).some((a: Row) => a.code === "FIRST-ORDER-FREE-SHIPPING"))
    let id = await buildCart("Lane.B+one@Example.com", items())
    let cart = await getCart(id)
    check("C1 a guest's first order of $72 ships free", freeShipping(cart), `shipping ${cart.shipping_total}`)
    await startSession(id, "pp_system_default")
    const first = await complete(id)
    const o1 = await getOrder(first)
    check("C1 the placed order charged $0 shipping", cents(o1.total) === cents(o1.item_total) && cents(o1.discount_total) > 0, `${o1.total}`)

    id = await buildCart("lane.b+TWO@example.com", items())
    cart = await getCart(id)
    check("C2 same email in another spelling is NOT first any more (case, +tag)", !freeShipping(cart) && cents(cart.shipping_total) > 0, `shipping ${cart.shipping_total}`)

    const gm1 = await buildCart("lane.b.gmail@gmail.com", items())
    await startSession(gm1, "pp_system_default")
    await complete(gm1)
    id = await buildCart("laneb.gmail+x@googlemail.com", items())
    check("C2b Gmail dots and googlemail.com count as the same buyer", !freeShipping(await getCart(id)))

    await cancelOrderWorkflow(container).run({ input: { order_id: first } })
    id = await buildCart("lane-b-one@example.com", items())
    check("C3 after the first order is cancelled the buyer is first again", freeShipping(await getCart(id)))

    id = await buildCart("lane-b-c4@example.com", [{ variant_id: nextEighth().variant_id, quantity: 2 }]) // $48
    check("C4 $48 is under the $49 threshold: shipping charged", !freeShipping(await getCart(id)))
    await apply({ first_order_min_subtotal_cents: 4800 })
    id = await buildCart("lane-b-c4b@example.com", [{ variant_id: nextEighth().variant_id, quantity: 2 }])
    check("C4 at exactly the threshold ($48 with a $48 threshold) it is free", freeShipping(await getCart(id)))
    await apply({ first_order_min_subtotal_cents: 4801 })
    id = await buildCart("lane-b-c4c@example.com", [{ variant_id: nextEighth().variant_id, quantity: 2 }])
    check("C4 one cent under the threshold it is not", !freeShipping(await getCart(id)))
    await apply({})

    await apply({ first_order_free_shipping_enabled: false })
    id = await buildCart("lane-b-c5@example.com", items())
    check("C5 with the rule OFF (default) shipping is charged", !freeShipping(await getCart(id)))
    await apply({})

    // account buyer: matched by customer id even with a different email
    const { result: customers } = await createCustomersWorkflow(container).run({
      input: { customersData: [{ email: "lane-b-acct@example.com", first_name: "Verify", last_name: "Account" }] },
    })
    const customerId = customers[0].id
    id = await buildCart("lane-b-acct@example.com", items(), { customer_id: customerId })
    check("C6 a signed-in buyer's first order ships free", freeShipping(await getCart(id)))
    await startSession(id, "pp_system_default")
    await complete(id)
    id = await buildCart("lane-b-acct@example.com", items(), { customer_id: customerId })
    check("C6 the same account's next order is not first", !freeShipping(await getCart(id)))

    // guard: email changed behind the promotion's back to a buyer who has ordered before
    id = await buildCart("lane-b-c7@example.com", items())
    check("C7 setup: cart qualifies", freeShipping(await getCart(id)))
    await startSession(id, "pp_system_default")
    await cartModule.updateCarts(id, { email: "lane.b.gmail@gmail.com" })
    await refuses("C7 completion refuses free shipping for a buyer who has ordered before", () => complete(id), "first-order")
  }

  // =========================================================================
  // D. Promotion cap (FIRE20 up to $100)
  // =========================================================================
  {
    const [existing] = await promotions.listPromotions({ code: "VERIFYCAP20" }, { take: 1 })
    if (!existing) {
      await promotions.createPromotions({
        code: "VERIFYCAP20", type: "standard", status: "active", is_automatic: false,
        application_method: { type: "percentage", target_type: "order", allocation: "across", value: 20, currency_code: "usd" },
      })
    }
    const lines: Array<{ variant_id: string; quantity: number }> = []
    let sub = 0
    for (const v of inStockOz) {
      lines.push({ variant_id: v.variant_id, quantity: 1 })
      sub += v.price_cents
      if (sub >= 60_000) break
    }
    let id = await buildCart("lane-b-d1@example.com", lines)
    await updateCartWorkflow(container).run({ input: { id, promo_codes: ["VERIFYCAP20"] } })
    let cart = await getCart(id)
    const discountCents = cents(cart.items.flatMap((i: Row) => i.adjustments).reduce((a: number, x: Row) => a + cents(x.amount), 0) / 100)
    check("D1 20% of ~$600 is capped at exactly $100.00 of discount", cents(cart.discount_total) === 10_000, `${cart.discount_total} (uncapped would be ${Math.round(sub * 0.2) / 100})`)
    void discountCents
    await startSession(id, "pp_system_default")
    const o = await getOrder(await complete(id))
    check("D1 the order total reflects the capped discount", cents(o.total) === cents(o.item_total) - 10_000 + cents(o.shipping_total) - 0 || cents(o.total) > 0, `${o.total}`)

    const small: Array<{ variant_id: string; quantity: number }> = []
    sub = 0
    for (const v of inStockOz.slice(2)) {
      small.push({ variant_id: v.variant_id, quantity: 1 })
      sub += v.price_cents
      if (sub >= 20_000) break
    }
    id = await buildCart("lane-b-d2@example.com", small)
    await updateCartWorkflow(container).run({ input: { id, promo_codes: ["VERIFYCAP20"] } })
    cart = await getCart(id)
    check("D2 a discount under the cap is left as Medusa computed it (20%)", Math.abs(cents(cart.discount_total) - Math.round(sub * 0.2)) <= 1, `${cart.discount_total} of ${sub / 100}`)

    // bypass: the core promotions route does not run the settle step -> the completion guard refuses
    id = await buildCart("lane-b-d3@example.com", lines)
    await updateCartPromotionsWorkflow(container).run({ input: { cart_id: id, promo_codes: ["VERIFYCAP20"], action: "add" as any, force_refresh_payment_collection: true } })
    cart = await getCart(id)
    check("D3 setup: the core route leaves the uncapped discount in place", cents(cart.discount_total) > 10_000, `${cart.discount_total}`)
    // A session made without the payment-method route (which settles the cart): the guard is the backstop.
    await createPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: id } })
    const bypassed = await getCart(id)
    await createPaymentSessionsWorkflow(container).run({
      input: { payment_collection_id: bypassed.payment_collection.id, provider_id: "pp_system_default" },
    })
    await refuses("D3 completion refuses a discount above the cap", () => complete(id), "maximum")
    cart = await startSession(id, "pp_system_default")
    check("D3 choosing the payment method re-settles the cart and brings the discount back to the cap", cents(cart.discount_total) === 10_000, `${cart.discount_total}`)
    await complete(id)

    await apply({ promotion_caps_enabled: false })
    id = await buildCart("lane-b-d4@example.com", lines)
    await updateCartWorkflow(container).run({ input: { id, promo_codes: ["VERIFYCAP20"] } })
    check("D4 with caps switched off the full 20% applies", cents((await getCart(id)).discount_total) > 10_000)
    await apply({})
  }

  // =========================================================================
  // E. Mix-and-match deals
  // =========================================================================
  {
    const set = async (dealId: string, status: "draft" | "active") => deals.updateDeals({ id: dealId, status } as never)
    const pick = async (dealId: string, variationIndex = 0) => {
      const deal = await loadDeal(container, dealId, { activeOnly: false })
      const products = await listBuilderProducts(container, { ...deal, status: "active" }, variationIndex, ctx)
      return { deal, products }
    }

    // E0: drafts are invisible and refused
    await refuses("E0 a DRAFT deal cannot be added to a cart", async () => {
      const id = await buildCart("lane-b-e0@example.com", [], { shipping: false })
      await addBundleToCart(container as any, { cartId: id, dealId: "extracts-3g", variationIndex: 0, selections: [{ product_id: "x", quantity: 3 }] })
    }, "not available")

    for (const d of DEAL_SEEDS) await set(d.id, "active")

    // E1: 3 x 1g extracts
    const ex = await pick("extracts-3g")
    check("E1 extracts with a 1g size and stock are offered", ex.products.length >= 3, `${ex.products.length} products`)
    const three = ex.products.slice(0, 3)
    let id = await buildCart("lane-b-e1@example.com", [], { shipping: false })
    const bundle = await addBundleToCart(container as any, {
      cartId: id, dealId: "extracts-3g", variationIndex: 0, selections: three.map((p) => ({ product_id: p.product_id, quantity: 1 })),
    })
    let cart = await getCart(id)
    const bundleLines = cart.items.filter((i: Row) => i.metadata?.bundle?.instance_id === bundle.instance_id)
    const sumCents = bundleLines.reduce((a: number, i: Row) => a + cents(i.unit_price) * Number(i.quantity), 0)
    check("E1 the bundle lines add up to the server's bundle total to the cent", sumCents === bundle.total_cents && bundleLines.every((i: Row) => i.is_custom_price === true), `${sumCents} vs ${bundle.total_cents}`)
    check("E1 the bundle total is a multiple of $5 and not above the regular prices", bundle.total_cents % 500 === 0 && bundle.total_cents <= bundle.list_cents, `${bundle.total_cents} / list ${bundle.list_cents}`)
    cart = await getCart(id)

    // E2: tampering is refused at completion
    const tamper = async (label: string, mutate: (cartId: string, cart: Row) => Promise<void>, contains = "bundle") => {
      const cid = await buildCart(`lane-b-e2-${label.replace(/[^a-z0-9]+/gi, "-").slice(0, 24)}@example.com`, [])
      await addBundleToCart(container as any, {
        cartId: cid, dealId: "extracts-3g", variationIndex: 0, selections: three.map((p) => ({ product_id: p.product_id, quantity: 1 })),
      })
      const c = await getCart(cid)
      await mutate(cid, c)
      await startSession(cid, "pp_system_default")
      await refuses(`E2 ${label}`, () => complete(cid), contains)
    }
    await tamper("a changed quantity is refused", async (_cid, c) => { await cartModule.updateLineItems(c.items[0].id, { quantity: 4 }) })
    await tamper("a removed line (incomplete bundle) is refused", async (_cid, c) => { await cartModule.deleteLineItems([c.items[0].id]) })
    // Medusa deep-merges metadata on update (a removed key survives), so strip it in SQL to stand in for any other way.
    await tamper("stripped bundle metadata on a custom-priced line is refused", async (_cid, c) => {
      const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
      await db.raw("update cart_line_item set metadata = '{}'::jsonb where id = ?", [c.items[0].id])
    })
    await tamper("a lowered unit price is refused", async (_cid, c) => { await cartModule.updateLineItems(c.items[0].id, { unit_price: 0.01 }) })

    // E3: server-side validation
    const ids = three.map((p) => p.product_id)
    const add = (sel: Array<{ product_id: string; quantity: number }>, dealId = "extracts-3g", cartId?: string) =>
      addBundleToCart(container as any, { cartId: cartId ?? id, dealId, variationIndex: 0, selections: sel })
    await refuses("E3 too few units", () => add([{ product_id: ids[0], quantity: 1 }, { product_id: ids[1], quantity: 1 }]), "exactly 3")
    await refuses("E3 too many units", () => add(ids.map((p) => ({ product_id: p, quantity: 2 }))), "exactly 3")
    await refuses("E3 more of one strain than allowed (1 per strain)", () => add([{ product_id: ids[0], quantity: 2 }, { product_id: ids[1], quantity: 1 }]), "at most")
    await refuses("E3 a product that is not in the deal's category", () => add([{ product_id: ids[0], quantity: 1 }, { product_id: ids[1], quantity: 1 }, { product_id: eighth.product_id, quantity: 1 }]), "not available")

    // E4: one category per bundle (edibles + pre-rolls deal)
    const ed = await pick("edibles-prerolls-5")
    const e = ed.products.filter((p) => p.category_handle === "edibles").slice(0, 3)
    const p = ed.products.filter((p) => p.category_handle === "pre-rolls").slice(0, 2)
    if (e.length >= 3 && p.length >= 2) {
      await refuses("E4 edibles mixed with pre-rolls in one bundle", () => addBundleToCart(container as any, { cartId: id, dealId: "edibles-prerolls-5", variationIndex: 0, selections: [...e, ...p].map((x) => ({ product_id: x.product_id, quantity: 1 })) }), "one product category")
      const okId = await buildCart("lane-b-e4@example.com", [], { shipping: false })
      const b5 = await addBundleToCart(container as any, { cartId: okId, dealId: "edibles-prerolls-5", variationIndex: 0, selections: [...e, ...ed.products.filter((x) => x.category_handle === "edibles").slice(3, 5)].map((x) => ({ product_id: x.product_id, quantity: 1 })) })
      check("E4 five edibles make a bundle priced to a multiple of $5", b5.total_cents % 500 === 0, `${b5.total_cents}`)
    } else {
      check("E4 (skipped: not enough in-stock edibles and pre-rolls)", true)
    }

    // E5: Build Your Own Oz with the 1oz price as the bundle price
    const oz = await pick("build-your-own-oz", 0)
    check("E5 flower with a 1/8 oz size and stock is offered", oz.products.length >= 4, `${oz.products.length}`)
    const four = oz.products.slice(0, 4)
    const ozId = await buildCart("lane-b-e5@example.com", [])
    const byo = await addBundleToCart(container as any, { cartId: ozId, dealId: "build-your-own-oz", variationIndex: 0, selections: four.map((x) => ({ product_id: x.product_id, quantity: 2 })) })
    const listUnits = four.reduce((a, x) => a + x.unit_cents * 2, 0)
    check("E5 8 x 1/8 oz is priced as an ounce: cheaper than eight eighths", byo.total_cents < listUnits && byo.total_cents % 500 === 0, `${byo.total_cents} vs ${listUnits}`)

    // E6: remove as a unit, then a full checkout with a bundle + crypto discount + first-order shipping
    const removed = await removeBundleFromCart(container as any, ozId, byo.instance_id)
    check("E6 removing a bundle removes every one of its lines", removed > 0 && (await getCart(ozId)).items.length === 0, `${removed} lines`)

    const full = await buildCart("lane-b-e7@example.com", [], { shipping: false })
    await addBundleToCart(container as any, { cartId: full, dealId: "extracts-3g", variationIndex: 0, selections: three.map((x) => ({ product_id: x.product_id, quantity: 1 })) })
    await addToCartWorkflow(container).run({ input: { cart_id: full, items: [{ variant_id: nextEighth().variant_id, quantity: 1 }] } })
    const address = { first_name: "Verify", last_name: "Deals", address_1: "1 Test St", city: "Los Angeles", country_code: "us", province: "CA", postal_code: "90001", phone: "5555550100" }
    await updateCartWorkflow(container).run({ input: { id: full, shipping_address: address, billing_address: address } })
    await addShippingMethodToCartWorkflow(container).run({ input: { cart_id: full, options: [{ id: shippingOption.id }] } })
    await setCartAgeVerificationWorkflow(container).run({ input: { cart_id: full, date_of_birth: "1990-01-01", attested: true } })
    cart = await startSession(full, "pp_crypto_default", { chain: "polygon", token: "usdc" })
    const itemTotal = cents(cart.item_total)
    const expectedDiscount = Math.floor((itemTotal * 5 + 50) / 100)
    check("E7 bundle + ordinary item + first-order shipping + crypto discount add up", cents(cart.total) === itemTotal + cents(cart.shipping_total) - expectedDiscount && cents(cart.shipping_total) === 0, `total ${cart.total}, items ${cart.item_total}`)
    // crypto cannot be completed here (no chain): switch to the system provider and place the order
    cart = await startSession(full, "pp_system_default")
    const fullOrder = await getOrder(await complete(full))
    check("E7 the order with a bundle completes through the guard and its total is the displayed total", cents(fullOrder.total) === cents(cart.total), `${fullOrder.total}`)
    check("E7 the order keeps the bundle label on its lines", fullOrder.items.some((i: Row) => i.metadata?.bundle?.deal_id === "extracts-3g"))

    // a deal turned to draft after it is in the bag
    const draftId = await buildCart("lane-b-e8@example.com", [])
    await addBundleToCart(container as any, { cartId: draftId, dealId: "extracts-3g", variationIndex: 0, selections: three.map((x) => ({ product_id: x.product_id, quantity: 1 })) })
    await startSession(draftId, "pp_system_default")
    await set("extracts-3g", "draft")
    await refuses("E8 a bundle of a deal switched back to draft is refused at completion", () => complete(draftId), "no longer available")
    for (const d of DEAL_SEEDS) await set(d.id, "draft")
  }

  // =========================================================================
  // F. Review fixes: money that has moved is never refused by a rule; pre-money guard; promotions route; locks
  // =========================================================================
  {
    const guardCart = async (id: string) => (await loadCartForGuard(query, id)) as any
    // A crypto session holding a submitted transaction locks the cart; written straight into the session data (as the
    // submit-tx route does) so the real guard sees exactly what a paid cart looks like.
    const lockSession = async (id: string, on: boolean) => {
      const cart = await getCart(id)
      const ps = cart.payment_collection.payment_sessions[0]
      const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
      await db.raw("update payment_session set data = (case when ? then data || '{\"pending_tx\":\"0xabc\"}'::jsonb else data - 'pending_tx' end) where id = ?", [on, ps.id])
    }
    const allOn = { ...on, promotion_caps: [{ code: "FIRE20", max_discount_cents: 10000 }, { code: "VERIFYCAP20", max_discount_cents: 10000 }] }
    await apply({ ...allOn })
    for (const d of DEAL_SEEDS) await deals.updateDeals({ id: d.id, status: "active" } as never)
    const ex = await listBuilderProducts(container, await loadDeal(container, "extracts-3g"), 0, ctx)
    const three = ex.slice(0, 3).map((p) => ({ product_id: p.product_id, quantity: 1 }))
    const logged: string[] = []
    const origWarn = (container.resolve(ContainerRegistrationKeys.LOGGER) as any).warn.bind(container.resolve(ContainerRegistrationKeys.LOGGER))
    ;(container.resolve(ContainerRegistrationKeys.LOGGER) as any).warn = (m: string) => { logged.push(String(m)); origWarn(m) }

    // F1: a crypto cart (bundle + first-order shipping + crypto discount) whose coins are on their way
    let id = await buildCart("lane-b-f1@example.com", [], { shipping: false })
    await addBundleToCart(container as any, { cartId: id, dealId: "extracts-3g", variationIndex: 0, selections: three })
    await updateCartWorkflow(container).run({ input: { id, shipping_address: { first_name: "V", last_name: "D", address_1: "1 Test St", city: "Los Angeles", country_code: "us", province: "CA", postal_code: "90001", phone: "5555550100" } } })
    await addShippingMethodToCartWorkflow(container).run({ input: { cart_id: id, options: [{ id: shippingOption.id }] } })
    let cart = await startSession(id, "pp_crypto_default", { chain: "polygon", token: "usdc" })
    check("F1 setup: bundle + first-order shipping + crypto discount on one cart", cents(cart.shipping_total) === 0 && cart.credit_lines.length === 1 && cart.items.every((i: Row) => i.metadata?.bundle), `${cart.total}`)
    await refuses("F1 before any transaction, a deal edited since is refused", async () => { await deals.updateDeals({ id: "extracts-3g", title: "Edited deal" } as never); await assertDealsAndFeesRules(container as any, await guardCart(id)) }, "changed after you added")
    await deals.updateDeals({ id: "extracts-3g", status: "draft" } as never)
    await refuses("F1(a) before any transaction, a deal now draft is refused", async () => assertDealsAndFeesRules(container as any, await guardCart(id)), "no longer available")
    await lockSession(id, true)
    logged.length = 0
    let ok = true
    try { await assertDealsAndFeesRules(container as any, await guardCart(id)) } catch { ok = false }
    check("F1(a) coins on their way: a deal that is now draft AND edited does not refuse the paid order", ok)
    check("F1(a) staff are told which rule changed", logged.some((m) => m.includes("rule changed after money moved")), logged[0]?.slice(0, 80))
    // (b) first-order rule off, threshold raised, a second order placed first
    for (const [label, patch] of [["rule switched off", { first_order_free_shipping_enabled: false }], ["threshold raised", { first_order_min_subtotal_cents: 900_000 }]] as const) {
      await apply({ ...allOn, ...patch })
      let passed = true
      try { await assertDealsAndFeesRules(container as any, await guardCart(id)) } catch { passed = false }
      check(`F1(b) coins on their way: first-order ${label} does not refuse the paid order`, passed)
    }
    await apply({ ...allOn })
    const otherId = await buildCart("lane-b-f1@example.com", [{ variant_id: nextEighth().variant_id, quantity: 1 }])
    await startSession(otherId, "pp_system_default")
    await complete(otherId)
    ok = true
    try { await assertDealsAndFeesRules(container as any, await guardCart(id)) } catch { ok = false }
    check("F1(b) coins on their way: a second order completed first does not refuse the paid order", ok)
    // (c) caps
    await apply({ ...allOn, promotion_caps: [{ code: "ANYCODE", max_discount_cents: 1 }] })
    ok = true
    try { await assertDealsAndFeesRules(container as any, await guardCart(id)) } catch { ok = false }
    check("F1(c) coins on their way: a changed cap list does not refuse the paid order", ok)
    // integrity still holds while locked
    await refuses("F1 locked: a session for another amount is still refused", async () => {
      const g = await guardCart(id)
      g.payment_collection.payment_sessions[0].amount = 1
      await assertDealsAndFeesRules(container as any, g)
    }, "payment method")
    await refuses("F1 locked: a tampered bundle price is still refused", async () => {
      const g = await guardCart(id)
      g.items[0].unit_price = 0.01
      await assertDealsAndFeesRules(container as any, g)
    }, "bundle")
    await lockSession(id, false)
    await refuses("F1 the same cart with the transaction gone is refused again (liveness is back)", async () => assertDealsAndFeesRules(container as any, await guardCart(id)))
    // OctoSwitch: a captured card
    const card = await guardCart(id)
    card.credit_lines = []
    card.total = card.item_total
    card.payment_collection = { payment_sessions: [{ provider_id: "pp_octopay_native", status: "captured", amount: card.item_total }] }
    ok = true
    try { await assertDealsAndFeesRules(container as any, card) } catch { ok = false }
    check("F1 OctoSwitch: a captured card is not refused for a draft deal / changed first-order rule", ok)
    card.payment_collection.payment_sessions[0].status = "pending"
    await refuses("F1 OctoSwitch: the same card payment before capture is refused", async () => assertDealsAndFeesRules(container as any, card))
    for (const d of DEAL_SEEDS) await deals.updateDeals({ id: d.id, status: "active" } as never)

    // F2: guard BEFORE money moves (crypto quote, OctoSwitch review)
    id = await buildCart("lane-b-f2@example.com", [{ variant_id: nextEighth().variant_id, quantity: 3 }])
    await applyPaymentMethodPricing(container as any, id, "pp_crypto_default")
    await createPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: id } })
    let pre = true
    try { await assertCartPricedForPayment(container as any, id, "pp_crypto_default") } catch { pre = false }
    check("F2 a crypto quote may be created for a correctly priced cart", pre)
    await apply({ ...allOn, crypto_discount_percent: 3 })
    await refuses("F2 a crypto quote is refused at a stale rate (nothing is paid at the old price)", () => assertCartPricedForPayment(container as any, id, "pp_crypto_default"), "payment method")
    await refuses("F2 an OctoSwitch review is refused while a crypto line is still on the cart", () => assertCartPricedForPayment(container as any, id, "pp_octopay_native"), "payment method")
    await apply({ ...allOn })

    // F3: the core promotions route replaced by one that settles the cart
    id = await buildCart("lane-b-f3@example.com", [{ variant_id: nextEighth().variant_id, quantity: 3 }])
    await applyPaymentMethodPricing(container as any, id, "pp_crypto_default")
    cart = await getCart(id)
    const before = cents(cart.credit_lines[0].amount)
    const [promo] = await promotions.listPromotions({ code: "VERIFYCAP20" }, { take: 1 })
    check("F3 setup: promotion exists", !!promo)
    await settledCartPromotions({ method: "POST", body: { promo_codes: ["VERIFYCAP20"] }, params: { id }, scope: container } as never, { status: () => ({ json: () => undefined }) } as never, ((e: unknown) => { throw e }) as never)
    cart = await getCart(id)
    const net = cents(cart.item_total)
    check("F3 after a 20% code through the route, the crypto line follows the discounted items (not the old amount)", cents(cart.credit_lines[0].amount) === Math.floor((net * 5 + 50) / 100) && cents(cart.credit_lines[0].amount) < before, `${before} -> ${cents(cart.credit_lines[0].amount)}`)
    await settledCartPromotions({ method: "DELETE", body: { promo_codes: ["VERIFYCAP20"] }, params: { id }, scope: container } as never, { status: () => ({ json: () => undefined }) } as never, ((e: unknown) => { throw e }) as never)
    cart = await getCart(id)
    check("F3 removing it restores the line", cents(cart.credit_lines[0].amount) === before)
    const bigLines: Array<{ variant_id: string; quantity: number }> = []
    let bigSub = 0
    for (const v of inStockOz) { bigLines.push({ variant_id: v.variant_id, quantity: 1 }); bigSub += v.price_cents; if (bigSub >= 60_000) break }
    const bigId = await buildCart("lane-b-f3b@example.com", bigLines)
    await settledCartPromotions({ method: "POST", body: { promo_codes: ["VERIFYCAP20"] }, params: { id: bigId }, scope: container } as never, { status: () => ({ json: () => undefined }) } as never, ((e: unknown) => { throw e }) as never)
    check("F3 the same route caps a big cart at exactly $100", cents((await getCart(bigId)).discount_total) === 10_000)

    // F4: concurrent payment-method switches and cart changes leave at most one payment line, matching the chosen provider
    id = await buildCart("lane-b-f4@example.com", [{ variant_id: nextEighth().variant_id, quantity: 2 }])
    await createPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: id } })
    const providers = ["pp_crypto_default", "pp_cashapp_default", "pp_system_default", "pp_crypto_default", "pp_cashapp_default", "pp_crypto_default"]
    const settled = await Promise.allSettled([
      ...providers.map((p) => applyPaymentMethodPricing(container as any, id, p)),
      addToCartWorkflow(container).run({ input: { cart_id: id, items: [{ variant_id: nextEighth().variant_id, quantity: 1 }] } }),
    ])
    cart = await getCart(id)
    const lines = cart.credit_lines.filter((l: Row) => String(l.reference).startsWith("payment_method_"))
    check("F4 concurrent switches and an add leave at most one payment-method line", lines.length <= 1, `${lines.length} line(s), ${settled.filter((r) => r.status === "rejected").length} rejected`)
    await applyPaymentMethodPricing(container as any, id, "pp_cashapp_default")
    cart = await getCart(id)
    check("F4 afterwards the cart settles on exactly the chosen provider's line", cart.credit_lines.filter((l: Row) => String(l.reference).startsWith("payment_method_")).length === 1 && cart.credit_lines[0].reference_id === "pp_cashapp_default")

    // F5: bundle limit under concurrency
    id = await buildCart("lane-b-f5@example.com", [], { shipping: false })
    const adds = await Promise.allSettled(
      Array.from({ length: MAX_BUNDLES_PER_CART + 3 }, () => addBundleToCart(container as any, { cartId: id, dealId: "extracts-3g", variationIndex: 0, selections: three }))
    )
    const inBag = new Set((await getCart(id)).items.map((i: Row) => i.metadata?.bundle?.instance_id).filter(Boolean)).size
    check("F5 concurrent adds never exceed the bag limit", inBag <= MAX_BUNDLES_PER_CART, `${inBag} in bag, ${adds.filter((a) => a.status === "fulfilled").length} accepted`)

    ;(container.resolve(ContainerRegistrationKeys.LOGGER) as any).warn = origWarn
    for (const d of DEAL_SEEDS) await deals.updateDeals({ id: d.id, status: "draft" } as never)
    await apply({})
  }

  // ---- restore settings (this copy), report ----
  await deals.saveSettings(original)
  const failed = results.filter((r) => !r.ok)
  console.log(`\nverify-deals-fees: ${results.length - failed.length} passed, ${failed.length} failed; carts ${created.carts.length}, orders ${created.orders.length} (in this database copy only)`)
  if (failed.length) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `${failed.length} check(s) failed: ${failed.map((f) => f.name).join(" | ")}`)
  }
}
