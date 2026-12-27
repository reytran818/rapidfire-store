import type { MedusaNextFunction, MedusaRequest, MedusaResponse, MiddlewareRoute } from "@medusajs/framework/http"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { CART_LOCKED_MESSAGE, cartIsLocked } from "../../modules/crypto-payment/lib/cart-lock"
import { hasValidAgeVerification } from "../age-verification"
import { clientIpOf, ipDigest } from "../client-ip"
import { deliveryService } from "../delivery/guard"
import { assertStoreCreditValid } from "../loyalty/guard"
import { assertCartPricedForPayment } from "../pricing-rules/pre-money"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"
import { rateAddress } from "../reviews/ip"
import { ORDERED_ALREADY, STILL_OPEN } from "./hand-over"

// Rapid Fire is a sub-store of the main store (owner, 2026-12-25). POST /store/forward-checkout { cart_id } of the plugin
// hands the cart to the main store, which takes the payment and keeps the order: completeCartWorkflow never runs for that cart here, and
// runCheckoutGuards never sees it. What they would refuse is refused by this file, before the cart leaves. What happens when the
// shopper comes back and orders here after all: hand-over.ts.

type Cart = {
  id: string
  email?: string | null
  metadata?: Record<string, unknown> | null
  shipping_address?: { address_1?: string | null } | null
  items?: Array<{ is_tax_inclusive?: boolean | null }> | null
  shipping_methods?: Array<{ is_tax_inclusive?: boolean | null }> | null
} & NonNullable<Parameters<typeof cartIsLocked>[0]>

type Container = Pick<MedusaContainer, "resolve">
const readCart = async (container: Container, id: string, fields: string[]): Promise<Cart | undefined> => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as { graph(args: Record<string, unknown>): Promise<{ data: Cart[] }> }
  return (await query.graph({ entity: "cart", fields, filters: { id } })).data[0]
}

/**
 * Our prices include tax (owner, 2026-10-17). The main store puts its own tax on top, so the plugin refuses every cart with such prices
 * (0.9.6 and 0.9.7; a test here tells when a later version takes them). The ways out are in docs/owner-decisions.md, question 88.
 */
const TAX_FIELDS = ["items.is_tax_inclusive", "shipping_methods.is_tax_inclusive"]
const includesTax = (cart?: Cart) => [...(cart?.items ?? []), ...(cart?.shipping_methods ?? [])].some((row) => row?.is_tax_inclusive === true)

export async function assertCartMayLeave(container: Container, cartId: string): Promise<void> {
  const cart = await readCart(container, cartId, [
    "id", "completed_at", "email", "metadata", "shipping_address.address_1", "shipping_methods.id", ...TAX_FIELDS,
    ...["provider_id", "status", "data"].map((field) => `payment_collection.payment_sessions.${field}`),
  ])
  // The plugin itself answers for a cart that is missing, somebody else's, or an order already.
  if (!cart || cart.completed_at) return
  const refuse = (message: string): never => {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message, "shopper_refusal")
  }
  if (includesTax(cart)) refuse(OTHER_METHOD)
  if (cartIsLocked(cart)) refuse(CART_LOCKED_MESSAGE)
  if (!hasValidAgeVerification(cart.metadata, cart.id)) refuse("Age verification required")
  // The main store would ask for these itself, at its own delivery price.
  if (!cart.email || !cart.shipping_address?.address_1 || !cart.shipping_methods?.length) refuse("Enter your contact, address and delivery first.")
  // The main store is not told which time was booked here, so nobody would come then.
  if ((await deliveryService(container).settings()).enabled) refuse("Main Store cannot book your delivery time. Please choose another payment method.")
  await assertStoreCreditValid(container, cartId)
  await assertCartPricedForPayment(container, cartId, "pp_octopay_native")
}

const OTHER_METHOD = "Main Store cannot take this order right now. Please choose another payment method."
const SLOW_DOWN = "That was several tries in a row. Wait a minute, then try again."

/** What a shopper reads instead of the plugin's code. An outage (busy, unavailable) has no words here: the storefront says "try again". */
export const REFUSED: Record<string, string> = {
  cart_empty: "Your cart is empty.",
  cart_completed: ORDERED_ALREADY,
  // A cart whose customer is signed out by now, or a guest's cart with a deal in it.
  cart_proof: "Main Store cannot take this cart. Sign in again if it belongs to your account, remove mix-and-match deals, or choose another payment method.",
  cart_unsupported: "Main Store cannot take this cart. Remove store credit or your promo code, or choose another payment method.",
  product_unavailable: "An item in your cart cannot be paid with Main Store right now. Remove it, or choose another payment method.",
  in_progress: STILL_OPEN,
  rate_limited: SLOW_DOWN,
  invalid_request: OTHER_METHOD,
  not_joined: OTHER_METHOD,
  forwarding_off: OTHER_METHOD,
  refused: OTHER_METHOD,
  currency_mismatch: OTHER_METHOD,
}

export async function guardForwardCheckout(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body: { code?: string; message?: string }) => {
    const message = body?.code && Object.prototype.hasOwnProperty.call(REFUSED, body.code) ? REFUSED[body.code] : undefined
    return json(message ? { ...body, ...(req.headers?.["x-rf-refusal"] ? { code: "shopper_refusal" } : {}), message } : body)
  }
  try {
    const cartId = (req.body as { cart_id?: unknown } | undefined)?.cart_id
    if (typeof cartId === "string") await assertCartMayLeave(req.scope, cartId)
  } catch (error) {
    return next(error)
  }
  return next()
}

let told = false
/**
 * The plugin says "supported" as soon as the store is joined. The checkout would then tick Main Store, and the press would refuse every
 * cart whose prices include tax. So for such a cart the answer is no, and the log says why.
 */
export async function guardForwardOffer(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body: { forward?: { supported?: boolean } }) => {
    const { cart_id: cartId } = req.query
    if (!body?.forward?.supported || typeof cartId !== "string") return json(body)
    readCart(req.scope, cartId, ["id", ...TAX_FIELDS]).then((cart) => {
      if (!includesTax(cart)) return json(body)
      if (!told) req.scope.resolve(ContainerRegistrationKeys.LOGGER).warn("THE MAIN STORE IS NOT OFFERED: our prices include tax, and the main store takes no such cart (docs/owner-decisions.md, question 88)")
      told = true
      return json({ ...body, forward: { ...body.forward, supported: false } })
    }).catch(next)
    return res
  }
  return next()
}

// The plugin counts the starts of one cart. This keeps one caller from having cart after cart judged.
const startsPerNetwork = new FixedWindowLimiter(60_000, 30, 10_000, "forward-checkout-ip")
const networkOf = (req: MedusaRequest) => {
  const ip = clientIpOf(req as never)
  return ip && ipDigest(rateAddress(ip))
}

/** Spread into src/api/middlewares.ts. Active whether or not the plugin is registered. */
export const forwardCheckoutRoutes: MiddlewareRoute[] = [
  { methods: ["GET"], matcher: "/store/octocart/config", middlewares: [guardForwardOffer] },
  { methods: ["POST"], matcher: "/store/forward-checkout", middlewares: [rateLimit([{ limiter: startsPerNetwork, key: networkOf }], SLOW_DOWN), guardForwardCheckout] },
]
