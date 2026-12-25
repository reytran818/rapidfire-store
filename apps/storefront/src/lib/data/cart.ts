"use server"

import { sdk } from "@lib/config"
import medusaError from "@lib/util/medusa-error"
import { messageOf, runAction, type ActionResult } from "@lib/util/action-result"
import { usStateCode } from "@lib/util/address"
import { HttpTypes } from "@medusajs/types"
import { revalidateTag } from "next/cache"
import { redirect, unstable_rethrow } from "next/navigation"
import {
  getAgeVerifiedCartId,
  getAuthHeaders,
  getCacheOptions,
  getCacheTag,
  getCartId,
  removeAgeVerifiedCartId,
  removeCartId,
  setAgeVerifiedCartId,
  setCartId,
} from "./cookies"
import { withShopperIp } from "@lib/util/shopper-ip"
import { ORDER_UNCONFIRMED, isCompletionRefusal } from "@lib/util/order-outcome"
import { getRegion } from "./regions"
import { getLocale } from "./locale-actions"
import { syncCartReferral } from "./affiliate"

/**
 * Retrieves a cart by its ID. If no ID is provided, it will use the cart ID from the cookies.
 * @param cartId - optional - The ID of the cart to retrieve.
 * @returns The cart object if found, or null if not found.
 */
export async function retrieveCart(cartId?: string, fields?: string) {
  const id = cartId || (await getCartId())
  fields ??=
    "*items, *region, *items.product, *items.variant, *items.thumbnail, *items.metadata, +items.total, *promotions, +shipping_methods.name, *credit_lines"

  if (!id) {
    return null
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  return await sdk.client
    .fetch<HttpTypes.StoreCartResponse>(`/store/carts/${id}`, {
      method: "GET",
      query: {
        fields,
      },
      headers,
      cache: "no-store",
    })
    .then(({ cart }: { cart: HttpTypes.StoreCart }) => cart)
    .catch(() => null)
}

const CART_FIELDS =
  "*items, *region, *items.product, *items.variant, *items.thumbnail, *items.metadata, +items.total, *promotions, +shipping_methods.name, *credit_lines"

/**
 * The shopper's cart, or null when there is none: no cart cookie, or the backend no longer has that cart (404).
 * Any other failure (timeout, server error, offline) throws: a cart that could not be read must never look empty,
 * and must never be replaced by a new one.
 */
// action-throws-ok: read for the cart page and getOrSetCart, which turn the failure into an honest message
export async function readCartOrMissing(fields: string = CART_FIELDS): Promise<HttpTypes.StoreCart | null> {
  const id = await getCartId()
  if (!id) return null
  try {
    const { cart } = await sdk.client.fetch<HttpTypes.StoreCartResponse>(`/store/carts/${id}`, {
      method: "GET",
      query: { fields },
      headers: { ...(await getAuthHeaders()) },
      cache: "no-store",
    })
    return cart
  } catch (error) {
    if (isMissingCart(error)) return null
    throw error
  }
}

/** True only for the backend's answer that the cart does not exist (404). Every other failure is not "missing". */
function isMissingCart(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 404
}

/**
 * Authoritative reconciliation. Null only for no cookie or a confirmed missing cart (404); any other failure must
 * throw rather than masquerade as an empty cart.
 */
// action-throws-ok: read for server components and callers that catch; a failure must not look like an empty result
export async function retrieveSettledCart(): Promise<HttpTypes.StoreCart | null> {
  const id = await getCartId()
  if (!id) return null
  try {
    const { cart } = await sdk.client.fetch<HttpTypes.StoreCartResponse>(`/store/carts/${id}`, {
      method: "GET",
      query: { fields: "*items, *items.product, *items.variant, *items.metadata, +items.total, *promotions, +shipping_methods.name, *credit_lines" },
      headers: { ...(await getAuthHeaders()) },
      cache: "no-store",
    })
    return cart
  } catch (error) {
    if (isMissingCart(error)) return null
    throw error
  }
}

// action-throws-ok: helper only called inside the try of an action that returns the failure
export async function getOrSetCart(countryCode: string) {
  const region = await getRegion(countryCode)

  if (!region) {
    throw new Error(`Region not found for country code: ${countryCode}`)
  }

  // A cart that could not be read throws here (the action reports it); only a missing cart is replaced.
  let cart = await readCartOrMissing("id,region_id")

  const headers = {
    ...(await getAuthHeaders()),
  }

  if (!cart) {
    const locale = await getLocale()
    const cartResp = await sdk.store.cart.create(
      { region_id: region.id, locale: locale || undefined },
      {},
      headers
    )
    cart = cartResp.cart

    await setCartId(cart.id)

    const cartCacheTag = await getCacheTag("carts")
    revalidateTag(cartCacheTag)
  }

  if (cart && cart?.region_id !== region.id) {
    await sdk.store.cart.update(cart.id, { region_id: region.id }, {}, headers)
    const cartCacheTag = await getCacheTag("carts")
    revalidateTag(cartCacheTag)
  }

  return cart
}

async function updateCartCore(data: HttpTypes.StoreUpdateCart) {
  const cartId = await getCartId()

  if (!cartId) {
    throw new Error("No existing cart found, please create one before updating")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  return sdk.store.cart
    .update(cartId, data, {}, headers)
    .then(async ({ cart }: { cart: HttpTypes.StoreCart }) => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)

      const fulfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fulfillmentCacheTag)

      return cart
    })
    .catch(medusaError)
}

async function addToCartCore({
  variantId,
  quantity,
  countryCode,
  beforeWrite,
}: {
  variantId: string
  quantity: number
  countryCode: string
  /** Called right before the line item request is sent (after the cart is found or created). */
  beforeWrite?: () => void
}) {
  if (!variantId) {
    throw new Error("Missing variant ID when adding to cart")
  }

  const cart = await getOrSetCart(countryCode)

  if (!cart) {
    throw new Error("Error retrieving or creating cart")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  beforeWrite?.()
  await sdk.store.cart
    .createLineItem(
      cart.id,
      {
        variant_id: variantId,
        quantity,
      },
      {},
      headers
    )
    .then(async () => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)

      const fulfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fulfillmentCacheTag)
    })
    .catch(medusaError)
}

async function updateLineItemCore({
  lineId,
  quantity,
  cartId: knownCartId,
}: {
  lineId: string
  quantity: number
  /** The cart the line was read from; the cookie is read only when the caller has none. */
  cartId?: string
}) {
  if (!lineId) {
    throw new Error("Missing lineItem ID when updating line item")
  }

  const cartId = knownCartId || (await getCartId())

  if (!cartId) {
    throw new Error("Missing cart ID when updating line item")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  await sdk.store.cart
    .updateLineItem(cartId, lineId, { quantity }, {}, headers)
    .then(async () => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)

      const fulfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fulfillmentCacheTag)
    })
    .catch(medusaError)
}

async function deleteLineItemCore(lineId: string, knownCartId?: string) {
  if (!lineId) {
    throw new Error("Missing lineItem ID when deleting line item")
  }

  const cartId = knownCartId || (await getCartId())

  if (!cartId) {
    throw new Error("Missing cart ID when deleting line item")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  await sdk.store.cart
    .deleteLineItem(cartId, lineId, {}, headers)
    .then(async () => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)

      const fulfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fulfillmentCacheTag)
    })
    .catch(medusaError)
}

/**
 * `refused`: the change was definitely NOT applied (no quantity write was sent, or the only write so far got a 4xx
 * refusal other than 408/409), so the bag may roll the shown quantity back at once. `unknown`: a write may have
 * committed (a lost backend answer, a 5xx a proxy can return after the change went through, a 408/409, or a failure
 * after an earlier write of this change succeeded), so the bag keeps the optimistic quantity until a read decides.
 */
export type BagChangeResult = { ok: true } | { ok: false; outcome: "refused" | "unknown"; message: string }

const BAG_CHANGE_FALLBACK = "We could not update your cart. Please try again."
/** The change was made in a cart this browser no longer uses (another tab signed out or in): nothing was sent. */
const CART_REPLACED = "Your cart changed. Please try again."

/** True only for a definite refusal answer: a 4xx that means "nothing was done". */
function isDefiniteRefusal(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 409
}

/**
 * The bag's single mutation: set the quantity of a variant (add when there is
 * no line yet, remove at 0). Returns a result instead of throwing, because Next
 * hides the message of an error thrown from a server action in production and
 * the bag needs it for its "rolled back" toast (e.g. "Only 2 left"), plus whether
 * the change was definitely refused or its outcome is unknown.
 */
export async function setBagQuantity(input: {
  variantId: string
  quantity: number
  countryCode: string
  /** A client hint only; the server resolves live lines before writing. */
  lineId?: string | null
  /**
   * The cart this change was made in (null: the bag had no cart yet). When the browser's cart cookie now names another
   * cart (or none), nothing is sent: the change belongs to a cart that was replaced.
   */
  cartId?: string | null
}): Promise<BagChangeResult> {
  // Quantity writes sent, and how many of them the backend confirmed.
  let sent = 0
  let committed = 0
  const write = async (send: () => Promise<unknown>) => {
    sent += 1
    await send()
    committed += 1
  }
  try {
    // A rejected or lost action response can leave client line ids stale. Resolve
    // the current ordinary lines before writing an absolute variant quantity.
    if (input.cartId && (await getCartId()) !== input.cartId) {
      return { ok: false, outcome: "refused", message: CART_REPLACED }
    }
    const cart = await retrieveSettledCart()
    // The cart this change was made in no longer exists: send nothing (the other lines of that bag would be dropped
    // behind a new one-item cart). The settlement read reports no cart, the bag empties and the next add starts a new one.
    if (input.cartId && (!cart || cart.id !== input.cartId)) {
      return { ok: false, outcome: "refused", message: CART_REPLACED }
    }
    const lines = (cart?.items ?? []).filter((line) =>
      line.variant_id === input.variantId &&
      !(line.metadata as { bundle?: { instance_id?: string } } | null)?.bundle?.instance_id
    )
    if (input.quantity <= 0) {
      for (const line of lines) await write(() => deleteLineItemCore(line.id, cart?.id))
    } else if (lines.length > 0) {
      await write(() => updateLineItemCore({ lineId: lines[0].id, quantity: input.quantity, cartId: cart?.id }))
      // Recover duplicate ordinary lines without ever changing bundle members.
      for (const line of lines.slice(1)) await write(() => deleteLineItemCore(line.id, cart?.id))
    } else {
      // The line item request is the quantity write; finding or creating the cart before it is not.
      let counted = false
      await addToCartCore({
        variantId: input.variantId,
        quantity: input.quantity,
        countryCode: input.countryCode,
        beforeWrite: () => { counted = true; sent += 1 },
      })
      if (counted) committed += 1
    }
    return { ok: true }
  } catch (error) {
    unstable_rethrow(error)
    const message = messageOf(error, BAG_CHANGE_FALLBACK)
    // Nothing was sent, or the first write was refused outright: nothing changed.
    const refused = committed === 0 && (sent === 0 || isDefiniteRefusal(error))
    return { ok: false, outcome: refused ? "refused" : "unknown", message }
  }
}

async function setShippingMethodCore({
  cartId,
  shippingMethodId,
}: {
  cartId: string
  shippingMethodId: string
}) {
  const headers = {
    ...(await getAuthHeaders()),
  }

  return sdk.store.cart
    .addShippingMethod(cartId, { option_id: shippingMethodId }, {}, headers)
    .then(async () => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)
    })
    .catch(medusaError)
}

/**
 * Tells the backend which payment method the shopper picked, BEFORE any payment session exists: it sets the
 * crypto discount / Cash App fee line from the cart's own totals and refreshes the payment collection, so a crypto
 * quote and the Cash App instructions are built from the final price. Switching method comes through here too.
 * Never throws for a provider that carries no price: only a refused request is reported.
 */
async function setPaymentMethodPricingCore(cartId: string, providerId: string | null) {
  const headers = {
    ...(await getAuthHeaders()),
  }
  await sdk.client
    .fetch(`/store/carts/${cartId}/payment-pricing`, {
      method: "POST",
      body: { provider_id: providerId },
      headers,
    })
    .then(async () => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)
    })
    .catch(medusaError)
}

/** Waits before each retry of the payment collection creation after lock contention; 3 attempts at most. */
const COLLECTION_RETRY_MS = [400, 1200]

/**
 * The one answer that means "the cart lock was busy", exactly as it reaches the storefront: Medusa's collection
 * workflow takes the cart lock with a 2 s wait (@medusajs/core-flows dist/cart/workflows/create-payment-collection-for-cart.js:63-67),
 * the Redis lock gives up with MedusaError CONFLICT "Timed-out acquiring lock." (@medusajs/locking-redis
 * dist/services/redis-lock.js:299), and the framework error handler sends every CONFLICT as 409 with this fixed text
 * (@medusajs/framework dist/http/middlewares/error-handler.js:51-55). The js-sdk FetchError keeps only status and message.
 */
const LOCK_CONTENTION_MESSAGE =
  "The request conflicted with another request. You may retry the request with the provided Idempotency-Key."

/**
 * True only for that 409 with that exact text. A refusal is never retried, whatever its wording ("Cart is locked",
 * the crypto cart lock "Your crypto payment is being confirmed; changes are locked."), nor is any other 409, a 5xx or
 * a network failure. Without Redis locking (in-memory lock) a lock timeout is a generic 500 and is NOT retried.
 */
function isLockContention(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  // message-ok: only compared with Medusa's fixed contention text, never shown
  const message = error instanceof Error ? error.message : ""
  return status === 409 && message === LOCK_CONTENTION_MESSAGE
}

/** The cart's payment collection id, created when missing. Retries only lock contention, never a refusal. */
async function ensurePaymentCollection(cartId: string, headers: Record<string, string>): Promise<string | undefined> {
  for (let attempt = 0; ; attempt++) {
    try {
      const resp = await sdk.client.fetch<{ payment_collection?: { id?: string } }>(`/store/payment-collections`, {
        method: "POST",
        headers,
        body: { cart_id: cartId },
      })
      return resp?.payment_collection?.id ?? undefined
    } catch (error) {
      if (!isLockContention(error)) throw error
      const wait = COLLECTION_RETRY_MS[attempt]
      // Still busy after the last retry: a plain failure (no status), so the shopper sees the generic message, never
      // the framework's idempotency-key text.
      if (wait === undefined) throw new Error("payment collection: cart lock still busy")
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
}

async function initiatePaymentSessionCore(
  cart: HttpTypes.StoreCart,
  data: HttpTypes.StoreInitializePaymentSession
) {
  const headers = {
    ...(await getAuthHeaders()),
  }

  // The price depends on the method (crypto discount, Cash App fee): settle it first.
  await setPaymentMethodPricingCore(cart.id, data.provider_id)

  // The first payment start of a cart also creates its payment collection, and Medusa's workflow for that waits only
  // 2 s for the cart lock: a backend still busy with the step before (the pricing write, its refresh) refused the
  // first try with a lock timeout, and the shopper saw "We could not start that payment method" until a retry.
  // Creating the collection is idempotent (the route returns the existing one), so only that exact lock contention is
  // retried briefly on its own (isLockContention); every refusal is reported at once.
  const collectionId = cart.payment_collection?.id ?? (await ensurePaymentCollection(cart.id, headers).catch(medusaError))

  return sdk.store.payment
    .initiatePaymentSession(collectionId ? { ...cart, payment_collection: { id: collectionId } as HttpTypes.StoreCart["payment_collection"] } : cart, data, {}, headers)
    .then(async (resp) => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)
      return resp
    })
    .catch(medusaError)
}

async function applyPromotionsCore(codes: string[]) {
  const cartId = await getCartId()

  if (!cartId) {
    throw new Error("No existing cart found")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  return sdk.store.cart
    .update(cartId, { promo_codes: codes }, {}, headers)
    .then(async () => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)

      const fulfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fulfillmentCacheTag)
    })
    .catch(medusaError)
}

/*
 * The exported cart writers below RETURN `{ ok: false, message }` instead of throwing: Next redacts the message of
 * an error thrown from a server action in production (tech-debt 26). Callers show `message` in an aria-live region.
 * The `...Core` functions above throw and are for use inside these wrappers and `setBagQuantity` only.
 */
export async function updateCart(data: HttpTypes.StoreUpdateCart): Promise<ActionResult<HttpTypes.StoreCart>> {
  return runAction(() => updateCartCore(data), "We could not update your cart. Please try again.")
}

export async function addToCart(input: Parameters<typeof addToCartCore>[0]): Promise<ActionResult> {
  return runAction(() => addToCartCore(input), "We could not add that to your cart. Please try again.")
}

export async function updateLineItem(input: { lineId: string; quantity: number }): Promise<ActionResult> {
  // The browser's own cart (cookie) only: a client never names the cart this action writes to.
  return runAction(() => updateLineItemCore({ lineId: input.lineId, quantity: input.quantity }), "We could not update your cart. Please try again.")
}

export async function deleteLineItem(lineId: string): Promise<ActionResult> {
  return runAction(() => deleteLineItemCore(lineId), "We could not remove that item. Please try again.")
}

export async function setShippingMethod(input: Parameters<typeof setShippingMethodCore>[0]): Promise<ActionResult> {
  return runAction(() => setShippingMethodCore(input), "We could not set the delivery method. Please try again.")
}

export async function setPaymentMethodPricing(cartId: string, providerId: string | null): Promise<ActionResult> {
  return runAction(() => setPaymentMethodPricingCore(cartId, providerId), "We could not set the payment method. Please try again.")
}

export async function initiatePaymentSession(
  cart: HttpTypes.StoreCart,
  data: HttpTypes.StoreInitializePaymentSession
): Promise<ActionResult> {
  return runAction(async () => {
    await initiatePaymentSessionCore(cart, data)
  }, "We could not start that payment method. Please try again.")
}

export async function applyPromotions(codes: string[]): Promise<ActionResult> {
  return runAction(() => applyPromotionsCore(codes), "We could not apply that code. Please try again.")
}

const errorMessage = (error: unknown) => messageOf(error)

const readAddress = (formData: FormData, prefix: string) => {
  const field = (name: string) => String(formData.get(`${prefix}.${name}`) ?? "")
  const province = field("province")

  return {
    first_name: field("first_name"),
    last_name: field("last_name"),
    address_1: field("address_1"),
    address_2: field("address_2"),
    company: field("company"),
    postal_code: field("postal_code"),
    city: field("city"),
    country_code: field("country_code"),
    // One spelling for a US state, whatever a browser filled in.
    province: (field("country_code") === "us" && usStateCode(province)) || province,
    phone: field("phone"),
  }
}

export async function setAddresses(
  _currentState: unknown,
  formData: FormData
) {
  try {
    if (!formData) {
      throw new Error("No form data found when setting addresses")
    }
    const cartId = await getCartId()
    if (!cartId) {
      throw new Error("No existing cart found when setting addresses")
    }

    const shippingAddress = readAddress(formData, "shipping_address")
    const sameAsBilling = formData.get("same_as_billing") === "on"

    if (shippingAddress.country_code === "us" && !usStateCode(shippingAddress.province)) {
      return { ok: false as const, message: "Choose your state." }
    }

    await updateCartCore({
      shipping_address: shippingAddress,
      billing_address: sameAsBilling
        ? shippingAddress
        : readAddress(formData, "billing_address"),
      email: String(formData.get("email") ?? ""),
    })
  } catch (e) {
    return { ok: false as const, message: errorMessage(e) }
  }

  redirect(
    `/${formData.get("shipping_address.country_code")}/checkout?step=delivery`
  )
}

export type AgeVerificationResult =
  | { success: true }
  | { success: false; error: string }

/**
 * Sends the date of birth and the "21 or older" attestation to the backend,
 * which validates them and stores the result on the cart. Errors are returned
 * (not thrown) so the server's own message reaches the form in production.
 */
export async function verifyCartAge(input: {
  dateOfBirth: string
  attested: boolean
}): Promise<AgeVerificationResult> {
  const cartId = await getCartId()

  if (!cartId) {
    return { success: false, error: "No cart found. Add an item to your cart first." }
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  try {
    await sdk.client.fetch(`/store/carts/${cartId}/age-verification`, {
      method: "POST",
      headers,
      body: {
        date_of_birth: input.dateOfBirth,
        attested: input.attested,
      },
    })
  } catch (err) {
    return { success: false, error: messageOf(err, "We could not verify your age. Please try again.") }
  }

  await setAgeVerifiedCartId(cartId)

  const cartCacheTag = await getCacheTag("carts")
  revalidateTag(cartCacheTag)

  return { success: true }
}

/**
 * Whether the crypto session has a verified on-chain payment (the crypto
 * lane's GET /store/crypto/payment-sessions/:id). The cart fetch is cached, so
 * the order button asks the backend directly instead of reading the cart.
 */
export async function isCryptoSessionVerified(
  sessionId: string
): Promise<boolean> {
  try {
    const { payment_session } = await sdk.client.fetch<{
      payment_session: { verified?: boolean }
    }>(`/store/crypto/payment-sessions/${sessionId}`, {
      method: "GET",
      headers: { ...(await getAuthHeaders()) },
      cache: "no-store",
    })

    if (payment_session?.verified) {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)
      return true
    }
  } catch {
    // Treat an unreachable or missing endpoint as "not verified yet".
  }

  return false
}

/** True when this storefront session already got a success answer for the cart. */
export async function isCartAgeVerifiedByCookie(cartId: string) {
  return (await getAgeVerifiedCartId()) === cartId
}

/**
 * `refused`: the backend answered that it did not place the order. `unknown`: the answer was lost or does not say
 * (the order may exist); the shopper may retry with the same cart id, which returns that order if it was placed.
 */
export type PlaceOrderFailure = { ok: false; message: string; outcome: "refused" | "unknown" }

/**
 * Places an order for a cart. If no cart ID is provided, it will use the cart ID from the cookies.
 * Callers pass the cart id they hold: the cookie is cleared before the redirect, so a retry after a lost answer must
 * still name the original cart (completing it again returns its one order).
 * On success it redirects to the confirmation page. When Medusa refuses the
 * completion (checkout guards such as the 21+ check or the Cash App unpaid-order
 * cap) it RETURNS `{ ok: false, message }` instead of throwing, because Next
 * redacts the message of an error thrown from a server action in production.
 * Runs inside `withShopperIp`, so the backend's per-IP Cash App cap sees the
 * shopper's address (tech-debt 11) rather than this server's.
 */
export async function placeOrder(
  cartId?: string
): Promise<PlaceOrderFailure | HttpTypes.StoreCart> {
  const id = cartId || (await getCartId())

  if (!id) {
    return { ok: false, outcome: "refused", message: "No existing cart found when placing an order" }
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  // Make sure the backend knows which referral code (if any) this cart carries before the order exists: the
  // order.placed subscriber reads that server-side record, never cart metadata. Silent, idempotent, record-only (no
  // promotion is applied here: the cart total must not change before completion) and bounded to 1.5 s.
  await syncCartReferral(undefined, { recordOnly: true, timeoutMs: 1500 }).catch(() => null)

  let cartRes: HttpTypes.StoreCompleteCartResponse
  try {
    cartRes = await withShopperIp(() => sdk.store.cart.complete(id, {}, headers))
  } catch (error) {
    if (!isCompletionRefusal(error)) {
      return { ok: false, outcome: "unknown", message: ORDER_UNCONFIRMED }
    }
    try {
      medusaError(error)
    } catch (e) {
      return { ok: false, outcome: "refused", message: messageOf(e, "Could not place the order") }
    }
    return { ok: false, outcome: "refused", message: "Could not place the order" }
  }

  const cartCacheTag = await getCacheTag("carts")
  revalidateTag(cartCacheTag)

  if (cartRes?.type === "order") {
    const countryCode =
      cartRes.order.shipping_address?.country_code?.toLowerCase()

    const orderCacheTag = await getCacheTag("orders")
    revalidateTag(orderCacheTag)

    await removeCartId()
    await removeAgeVerifiedCartId()
    redirect(`/${countryCode}/order/${cartRes?.order.id}/confirmed`)
  }

  // Completion-result errors have no HTTP refusal status, so their workflow text is untrusted.
  return { ok: false, outcome: "refused", message: messageOf(cartRes.error, "Could not place the order") }
}

// action-throws-ok: read for server components and callers that catch
export async function listCartOptions() {
  const cartId = await getCartId()
  const headers = {
    ...(await getAuthHeaders()),
  }
  const next = {
    ...(await getCacheOptions("shippingOptions")),
  }

  return await sdk.client.fetch<{
    shipping_options: HttpTypes.StoreCartShippingOption[]
  }>("/store/shipping-options", {
    query: { cart_id: cartId },
    next,
    headers,
    cache: "force-cache",
  })
}
