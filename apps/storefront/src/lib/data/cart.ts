"use server"

import { sdk } from "@lib/config"
import medusaError, { OVER_STOCK_MESSAGE } from "@lib/util/medusa-error"
import { messageOf, runAction, ShopperMessage, type ActionResult } from "@lib/util/action-result"
import { addedSince } from "@lib/util/added-since"
import { isCartAgeVerified } from "@lib/util/age"
import { changedDetails, deliveryOptionOf } from "@lib/util/checkout-changes"
import { ageErrors, detailErrors, firstError, readFields, type CheckoutFields, type FieldErrors } from "@lib/util/checkout-fields"
import { cartGoods } from "@lib/util/checkout-view"
import { isLockContention } from "@lib/util/lock-contention"
import { convertToLocale } from "@lib/util/money"
import { MAIN_STORE, isCashAppProvider, isOctoPayProvider, isOrderedFirst } from "@lib/util/payment-provider"
import { HttpTypes } from "@medusajs/types"
import { revalidateTag } from "next/cache"
import { redirect, unstable_rethrow } from "next/navigation"
import {
  getAuthHeaders,
  getCacheOptions,
  getCacheTag,
  getCartId,
  getHandedOverCart,
  removeCartId,
  removeHandedOverCart,
  setCartId,
  setHandedOverCart,
} from "./cookies"
import { withShopperIp } from "@lib/util/shopper-ip"
import { ORDER_UNCONFIRMED, isCompletionRefusal } from "@lib/util/order-outcome"
import { getDeliveryWindows } from "./delivery"
import { getRegion } from "./regions"
import { getLocale } from "./locale-actions"
import { bindFriend } from "./friends"
import { syncCartReferral } from "./affiliate"
import { handOver, handOverState, isSignedOut } from "./main-store"
import { readOwnCart } from "./own-cart"

/**
 * A cart for the browser. The payment that is open on it stays here: a Cash App one holds the cashtag and the link to pay, which
 * belong to the page of an order, and a press that was stopped or refused leaves one on the cart.
 */
const withoutPayment = (cart: HttpTypes.StoreCart | null): HttpTypes.StoreCart | null => cart && { ...cart, payment_collection: undefined }

/** The shopper's cart for the cart page and the shell, or null when there is none. A cart that could not be read throws (`readOwnCart`). */
// action-throws-ok: read for server components and route handlers, which turn the failure into an honest message
export async function readCartOrMissing(): Promise<HttpTypes.StoreCart | null> {
  return withoutPayment(await readOwnCart())
}

/**
 * Authoritative reconciliation. Null only for no cookie, a confirmed missing cart (404) or a cart that is an order already (what is
 * added next starts a new one); any other failure must throw rather than masquerade as an empty cart.
 */
// action-throws-ok: read for server components and callers that catch; a failure must not look like an empty result
export async function retrieveSettledCart(): Promise<HttpTypes.StoreCart | null> {
  const cart = await readOwnCart(
    "*items, *items.product, *items.variant, *items.metadata, +items.total, *promotions, +shipping_methods.name, *credit_lines"
  )
  return cart?.completed_at ? null : withoutPayment(cart)
}

// action-throws-ok: helper only called inside the try of an action that returns the failure
export async function getOrSetCart(countryCode: string) {
  const region = await getRegion(countryCode)

  if (!region) {
    throw new Error(`Region not found for country code: ${countryCode}`)
  }

  // A cart that could not be read throws here (the action reports it). Only a missing cart is replaced, and one that is an order
  // already: when the answer to that order got lost, this browser still holds its cookie.
  const held = await readOwnCart("id,region_id,completed_at")
  let cart = held?.completed_at ? null : held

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

const BAG_CHANGE_FALLBACK = "We couldn’t confirm the change. Check your cart before trying again."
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
  /** Size stock shown by the shop. Backend inventory checks remain authoritative. */
  stock?: number | null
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
    const size = (cart?.items ?? []).filter((line) => line.variant_id === input.variantId)
    const lines = size.filter((line) =>
      !(line.metadata as { bundle?: { instance_id?: string } } | null)?.bundle?.instance_id
    )
    if (input.stock != null && Number.isFinite(input.stock)) {
      const ordinary = lines.reduce((sum, line) => sum + line.quantity, 0)
      const bundled = size.reduce((sum, line) => sum + line.quantity, 0) - ordinary
      const total = input.quantity + bundled
      if (bundled > 0 && input.quantity > ordinary && total > input.stock) {
        // The page hint can be stale. Only a fresh count can rule out the combined quantity.
        const productId = size.find((line) => line.product_id)?.product_id
        if (productId) {
          const units = await import("./bag-stock")
            .then(({ variantStockOf }) => variantStockOf(input.countryCode, [productId]))
            .catch(() => null)
          const available = units?.[input.variantId]
          if (available != null && total > available) {
            return { ok: false, outcome: "refused", message: OVER_STOCK_MESSAGE }
          }
        }
      }
    }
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
    .then(async ({ cart }) => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)
      return cart
    })
    .catch(medusaError)
}

/**
 * Tells the backend which payment method the shopper picked, BEFORE any payment session exists: it sets the
 * crypto discount / Cash App fee line from the cart's own totals and refreshes the payment collection, so a crypto
 * quote and the Cash App instructions are built from the final price. Switching method comes through here too.
 * Never throws for a provider that carries no price: only a refused request is reported.
 * Gives the cart's total with that method.
 */
async function setPaymentMethodPricingCore(cartId: string, providerId: string | null) {
  const headers = {
    ...(await getAuthHeaders()),
  }
  return sdk.client
    .fetch<{ payment_pricing: { total: number } }>(`/store/carts/${cartId}/payment-pricing`, {
      method: "POST",
      body: { provider_id: providerId },
      headers,
    })
    .then(async (answer) => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)
      return answer.payment_pricing.total
    })
    .catch(medusaError)
}

/** Waits before each retry of the payment collection creation after lock contention; 3 attempts at most. */
const COLLECTION_RETRY_MS = [400, 1200]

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

const NOT_AVAILABLE = "This payment method is not available right now. Please choose another one."

/** The payment that is open on the cart for this method. */
const openPaymentOf = (collection: HttpTypes.StorePaymentCollection | undefined, providerId: string) =>
  collection?.payment_sessions?.find((one) => one.provider_id === providerId && (one.status === "pending" || one.status === "authorized"))

/** Opens the payment for what the cart costs now. The cart must be priced for the method already (`setPaymentMethodPricingCore`). */
async function openPaymentCore(cart: HttpTypes.StoreCart, providerId: string) {
  const headers = {
    ...(await getAuthHeaders()),
  }

  // The first payment start of a cart also creates its payment collection, and Medusa's workflow for that waits only
  // 2 s for the cart lock: a backend still busy with the step before (the pricing write, its refresh) refused the
  // first try with a lock timeout, and the shopper saw "We could not start that payment method" until a retry.
  // Creating the collection is idempotent (the route returns the existing one), so only that exact lock contention is
  // retried briefly on its own (isLockContention); every refusal is reported at once.
  const collectionId = cart.payment_collection?.id ?? (await ensurePaymentCollection(cart.id, headers).catch(medusaError))

  const { payment_collection } = await sdk.store.payment
    .initiatePaymentSession(
      collectionId ? { ...cart, payment_collection: { id: collectionId } as HttpTypes.StoreCart["payment_collection"] } : cart,
      { provider_id: providerId },
      {},
      headers
    )
    .catch(medusaError)
  revalidateTag(await getCacheTag("carts"))

  const session = openPaymentOf(payment_collection, providerId)
  if (!session) throw new ShopperMessage(NOT_AVAILABLE)
  return session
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
    .then(async ({ cart }) => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag)

      return (cart.promotions ?? []).flatMap(({ code }) => code ?? [])
    })
    .catch((error: unknown) => {
      if (error instanceof Error && (error as { status?: number }).status === 400) {
        for (const code of codes) {
          const invalid = `The promotion code ${code} is invalid`
          // message-ok: exact SDK contract selects local copy using the submitted code only
          if (error.message === invalid) throw new ShopperMessage(invalid)
        }
      }
      medusaError(error)
    })
}

/*
 * The exported cart writers below RETURN `{ ok: false, message }` instead of throwing: Next redacts the message of
 * an error thrown from a server action in production (tech-debt 26). Callers show `message` in an aria-live region.
 * The `...Core` functions above throw and are for use inside these wrappers and `setBagQuantity` only.
 */
export async function addToCart(input: Parameters<typeof addToCartCore>[0]): Promise<ActionResult> {
  return runAction(() => addToCartCore(input), "We could not add that to your cart. Please try again.")
}

export async function updateLineItem(input: { lineId: string; quantity: number }): Promise<ActionResult> {
  // The browser's own cart (cookie) only: a client never names the cart this action writes to.
  return runAction(() => updateLineItemCore({ lineId: input.lineId, quantity: input.quantity }), "We couldn’t confirm the change. Check your cart before trying again.")
}

export async function deleteLineItem(lineId: string): Promise<ActionResult> {
  return runAction(() => deleteLineItemCore(lineId), "We could not remove that item. Please try again.")
}

export async function setPaymentMethodPricing(cartId: string, providerId: string | null): Promise<ActionResult> {
  return runAction(async () => {
    await setPaymentMethodPricingCore(cartId, providerId)
  }, "We could not set the payment method. Please try again.")
}

/** Answers with the codes the cart holds now: Medusa leaves out a code that changes nothing on this cart, and does not say so. */
export async function applyPromotions(codes: string[]): Promise<ActionResult<string[]>> {
  return runAction(() => applyPromotionsCore(codes), "We could not apply that code. Please try again.")
}

/** What the checkout form sends: the cart it was drawn for and everything typed, picked and ticked. */
export type CheckoutInput = { cartId: string; fields: CheckoutFields }
/** The press sends what it agrees to as well: the total on the button and the goods beside it (`cartGoods`). */
/** `shownWindow`: the reserved delivery window on the page, by its start. None when the page asked for none. */
type OrderInput = CheckoutInput & { shownTotal: number; shownGoods: string; shownWindow?: string }

const CHECKOUT_FAILED = "We could not save your details. Check your connection and try again."
const CHECKOUT_CHANGED = "Your cart changed. Check it, then place your order."
const WINDOW_CHANGED = "Your delivery window changed. Check it, then place your order."
/** What the backend answers when the cart belongs to an account and this browser is not signed in to it, or not any more. */
const SIGN_IN_FIRST = "Sign in to update this cart"

async function readCheckoutCart(cartId: string): Promise<HttpTypes.StoreCart> {
  const { cart } = await sdk.client
    .fetch<HttpTypes.StoreCartResponse>(`/store/carts/${encodeURIComponent(cartId)}`, {
      method: "GET",
      headers: { ...(await getAuthHeaders()) },
      cache: "no-store",
    })
    .catch(async (error: { status?: number }) => {
      if (error?.status !== 404) throw error
      // It is gone. The page is drawn again without it, and the backend's words, which name it by its id, stay here.
      revalidateTag(await getCacheTag("carts"))
      throw new ShopperMessage(CHECKOUT_CHANGED)
    })
  return cart
}

/** A refusal that belongs to one field of the form. */
class FieldRefusal extends Error {
  constructor(readonly field: string, readonly text: string) {
    super(text)
  }
}

/** Why a step failed: a text beside its field or beside the button, or `signIn` for a sign-in that ran out (one lasts a day). */
type Failure = { message: string; errors?: FieldErrors; signIn?: boolean }

const failed = (error: unknown): Failure => {
  if (error instanceof FieldRefusal) return { message: "", errors: { [error.field]: error.text } }
  const message = isLockContention(error) ? CHECKOUT_FAILED : messageOf(error, CHECKOUT_FAILED)
  return message === SIGN_IN_FIRST ? { message: "", signIn: true } : { message }
}

/** Whether a payment is open that comes before its order (a crypto transfer, a card of this store). Its shopper can be paying at this moment. */
const isBeingPaid = (cart: HttpTypes.StoreCart) =>
  !!cart.payment_collection?.payment_sessions?.some(
    ({ provider_id, status }) => !isOrderedFirst(provider_id) && (status === "pending" || status === "authorized")
  )

/**
 * Writes every part of the form that is complete and that the cart does not hold yet. One after the other, never side by
 * side: each write settles the cart's totals, and the 21+ record is kept with the rest of the cart's metadata.
 *
 * That record is the shopper's own tick, signed by the backend for this cart. An order (`ordering`) gets a new one from the tick
 * of this very press, so a record that the backend does not take any more (signed with an earlier key) never stands in the way.
 * A tick that is taken away takes the record with it, and so does a form that opens without one on a record of before 2026-12-25,
 * which held a date of birth: Medusa drops a key of the metadata that is written as "". Not while the cart is being paid, in another
 * tab for example: money that has moved gets no order without the record.
 */
async function saveCompleteParts(cart: HttpTypes.StoreCart, fields: CheckoutFields, ordering = false): Promise<HttpTypes.StoreCart> {
  const details = firstError(detailErrors(fields)) ? null : changedDetails(cart, fields)
  if (details) cart = await updateCartCore(details)
  // Read from the cart as it is after the address: another address can take the chosen delivery option away.
  const option = fields.shipping_option_id
  if (option && deliveryOptionOf(cart) !== option) {
    try {
      cart = await setShippingMethodCore({ cartId: cart.id, shippingMethodId: option })
    } catch (error) {
      if (!isDefiniteRefusal(error)) throw error
      // The page is drawn again with the methods there are now.
      revalidateTag(await getCacheTag("carts"))
      throw new FieldRefusal("shipping_option_id", messageOf(error))
    }
  }
  if (fields.attested && (ordering || !isCartAgeVerified(cart))) {
    await sdk.client
      .fetch(`/store/carts/${cart.id}/age-verification`, { method: "POST", headers: { ...(await getAuthHeaders()) }, body: { attested: true } })
      .catch(medusaError)
    revalidateTag(await getCacheTag("carts"))
  } else if (!fields.attested && cart.metadata?.age_verification && !isBeingPaid(cart)) {
    cart = await updateCartCore({ metadata: { age_verification: "" } })
  }
  return cart
}

export type SaveCheckoutResult = { ok: true } | ({ ok: false } & Failure)

/**
 * Saves the checkout form while the shopper goes on: contact and addresses once they are complete, the delivery option,
 * the 21+ record. `submitCheckout` repeats whatever got lost here, so a failure needs no answer unless it names a field.
 */
export async function saveCheckout(input: CheckoutInput): Promise<SaveCheckoutResult> {
  try {
    const cart = await readCheckoutCart(input.cartId)
    if (cart.completed_at || (await getCartId()) !== cart.id) return { ok: false, message: CART_REPLACED }
    await saveCompleteParts(cart, readFields(input.fields))
    return { ok: true }
  } catch (error) {
    unstable_rethrow(error)
    return { ok: false, ...failed(error) }
  }
}

/**
 * `stopped`: this press sent no order. It says nothing about an earlier press whose answer was lost. `refused` and
 * `unknown` are the answers of `placeOrder`.
 */
type CheckoutFailure = { ok: false; outcome: "stopped" | PlaceOrderFailure["outcome"] } & Failure

const stopped = (why: Failure): CheckoutFailure => ({ ok: false, outcome: "stopped", ...why })

/**
 * The one press of the checkout: saves what the cart does not hold yet, opens the payment and places the order, in one
 * trip. `{ ok: true }` means that the shopper pays first: on the page at `url`, or in a step of this store when there is none.
 * A cart that is paid on the main store already gets the page that says so.
 *
 * The press agrees to what stood on the page: when the cart holds other goods or another delivery window by now, or comes to another total, the order is not
 * placed. The page is drawn again with what is true, and the next press agrees to that. The total is compared before a payment is
 * opened, so a press that is stopped leaves none behind. The backend still judges everything (`runCheckoutGuards`).
 */
export async function submitCheckout(input: OrderInput): Promise<CheckoutFailure | { ok: true; url?: string }> {
  const { cartId, shownTotal } = input
  const fields = readFields(input.fields)
  try {
    const [found, handedOver, windows] = await Promise.all([
      readCheckoutCart(cartId),
      handOverState(cartId),
      input.shownWindow ? getDeliveryWindows(cartId) : null,
      bindFriend({ quick: true }).catch(() => false),
    ])
    // An earlier press placed the order and its answer was lost: completing the same cart returns that one order.
    if (found.completed_at) return await placeOrder(cartId)
    // Paid on the main store, and this is a form that the browser kept from before: no second order with another method.
    if (handedOver === "paid") {
      if ((await getHandedOverCart())?.id !== cartId) await setHandedOverCart({ id: cartId })
      return { ok: true, url: "/checkout/return" }
    }
    // Another tab put another cart in this browser, or something else in this one. The page is drawn again, so the next press
    // orders what the shopper sees.
    if ((await getCartId()) !== cartId || cartGoods(found) !== input.shownGoods) {
      revalidateTag(await getCacheTag("carts"))
      return stopped({ message: CHECKOUT_CHANGED })
    }
    // Another tab reserved another time. A window that is gone, or cannot be read, is for the backend to judge.
    if (windows?.selected && windows.selected.start !== input.shownWindow) {
      revalidateTag(await getCacheTag("carts"))
      return stopped({ message: WINDOW_CHANGED })
    }

    const wrong: FieldErrors = {
      ...detailErrors(fields),
      ...(fields.shipping_option_id ? {} : { shipping_option_id: "Choose a delivery method." }),
      ...ageErrors(fields),
    }
    if (firstError(wrong)) return stopped({ message: "", errors: wrong })

    const cart = await saveCompleteParts(found, fields, true)

    const cents = (amount: number) => Math.round(amount * 100)
    // The tick was written a moment ago, so this answer brings the page with what is true now.
    const changed = (total: number) => {
      const money = (amount: number) => convertToLocale({ amount, currency_code: cart.currency_code })
      return stopped({ message: `Your total changed from ${money(shownTotal)} to ${money(total)}. Check it, then place your order.` })
    }
    // A promotion code can pay for everything, and then no method is needed.
    const method = Number(cart.total) > 0 ? fields.provider_id : ""
    if (!method && Number(cart.total) > 0) {
      // A page with nothing to pay offered no method, so there was nothing to choose.
      return cents(shownTotal) > 0 ? stopped({ message: "", errors: { provider_id: "Choose how to pay." } }) : changed(Number(cart.total))
    }

    const attempt = async (anew: boolean) => {
      // A payment that is open already is kept (`reused`), unless it is wanted `anew`: opening another one deletes it, and an
      // earlier press whose answer was lost may be placing the order with it at this moment. Any change of the cart's total has
      // deleted it by now. The main store, and a card of this store, open theirs on a page of their own.
      const open = anew || isOctoPayProvider(method) ? undefined : openPaymentOf(cart.payment_collection, method)
      const answered = <Answer>(answer: Answer) => ({ answer, reused: !!open })
      // The main store sets its own price for its payment methods.
      const total = open ? Number(open.amount) : await setPaymentMethodPricingCore(cartId, method && method !== MAIN_STORE ? method : null)
      if (cents(total) !== cents(shownTotal)) return { answer: changed(total), reused: false }
      if (cents(total) <= 0) return answered(await placeOrder(cartId))
      if (method === MAIN_STORE) {
        const url = await handOver(cartId)
        await setHandedOverCart(cart)
        return answered({ ok: true as const, url })
      }
      if (!isOctoPayProvider(method)) {
        const session = open ?? (await openPaymentCore(cart, method))
        // A Cash App order without these could not be paid: they are the instructions on its page.
        if (isCashAppProvider(method) && !["cashtag", "reference", "amount", "pay_url"].every((key) => session.data?.[key])) {
          throw new ShopperMessage(NOT_AVAILABLE)
        }
        // A price that moved between the two requests.
        if (cents(Number(session.amount)) !== cents(shownTotal)) return { answer: changed(Number(session.amount)), reused: false }
      }
      return answered(isOrderedFirst(method) ? await placeOrder(cartId) : { ok: true as const })
    }
    const { answer, reused } = await attempt(false)
    if (!reused || answer.ok || answer.outcome !== "refused") return answer
    // The payment of an earlier press can be worn out: its price is not today's, or an order that failed has used it up. The
    // backend's words do not say whether that was the reason, but they do say that nothing was ordered, so every refusal of a
    // kept payment gets one more try with a new one.
    return (await attempt(true)).answer
  } catch (error) {
    unstable_rethrow(error)
    // The order of an earlier press can land while this one is being prepared, which refuses every change to the cart.
    const placed = await readCheckoutCart(cartId).then((cart) => !!cart.completed_at).catch(() => false)
    if (placed) return await placeOrder(cartId)
    return stopped(failed(error))
  }
}

/**
 * `state`: how the payment stands, `null` when nobody can say just now. `gone`: no cart of this browser is being paid there, or not any
 * more. `signed-out`: the cart belongs to an account, only that account is told, and nobody is signed in.
 * `added`: about what was put into the paid cart afterwards. `waiting`: it could not be moved just now, so ask again. `short`: some of it
 * is not sold any more. `unknown`: this browser does not know what was handed over, so it cannot tell.
 */
export type MainStoreOrder = { state: "paid" | "pending" | "failed" | "none" | "gone" | "signed-out" | null; added?: "waiting" | "short" | "unknown" }

/**
 * How the payment on Main Store's page stands, for the page that the shopper comes back to. A paid cart has become an order on the
 * main store, so it is done here as well and its cookie goes. It is the cart that was handed over, which is not always the one that
 * this browser holds by now.
 */
export async function checkMainStoreOrder(countryCode: string): Promise<MainStoreOrder> {
  const handedOver = await getHandedOverCart()
  const cartId = handedOver?.id ?? (await getCartId())
  if (!cartId) return { state: "gone" }
  // The shopper waits for this very answer: longer than the backend waits for the main store (8 s), not as long as the page (15 s).
  const state = await handOverState(cartId, 10_000)
  if (state === "paid") return { state, added: await letGoOfPaid(cartId, handedOver?.lines, countryCode) }
  // This cart was never handed over. "Your payment did not complete" would be wrong for somebody who paid for the one before.
  if (!handedOver && state) return { state: state === "pending" || state === "failed" ? state : "gone" }
  // The plugin says nothing at the slightest doubt about whose cart it is. Signing in helps only somebody who is signed out by now.
  if (state === "refused") return { state: handedOver?.account && (await isSignedOut()) ? "signed-out" : null }
  return { state: state === "absent" ? null : state }
}

/**
 * What was handed over is paid. What was put into the cart afterwards is not, so it moves to a cart of its own: the paid one can never be
 * ordered again. A deal is never among it, because the backend adds none before the payment there is closed.
 */
async function letGoOfPaid(cartId: string, lines: ReadonlyMap<string, number> | undefined, countryCode: string): Promise<MainStoreOrder["added"]> {
  const here = (await getCartId()) === cartId
  let added: MainStoreOrder["added"] = here && !lines ? "unknown" : undefined
  if (here && lines) {
    try {
      const rest = addedSince((await readOwnCart("id,items.id,items.variant_id,items.quantity"))?.items ?? [], lines)
      // The first of it opens the new cart.
      if (rest.length) await removeCartId()
      for (const size of rest) {
        await addToCartCore({ ...size, countryCode }).catch((error) => {
          // "Too many requests" says nothing about the size.
          if (!isDefiniteRefusal(error) || error.status === 429) throw error
          added = "short"
        })
      }
    } catch {
      // This browser keeps the paid cart, and the next look at it leads here again (`paidOnMainStore`), to a new cart from the start.
      await setCartId(cartId)
      return "waiting"
    }
  }
  await letGoOf(cartId)
  return added
}

/** This browser is done with a cart that is an order now. It keeps another cart that was started since. */
async function letGoOf(cartId: string) {
  if ((await getCartId()) === cartId) await removeCartId()
  if ((await getHandedOverCart())?.id === cartId) await removeHandedOverCart()
  revalidateTag(await getCacheTag("carts"))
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
export async function placeOrder(cartId?: string): Promise<PlaceOrderFailure> {
  const id = cartId || (await getCartId())

  if (!id) {
    return { ok: false, outcome: "refused", message: "Cart not found. Open your cart to check your items." }
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  // Make sure the backend knows which referral code (if any) this cart carries before the order exists: the
  // order.placed subscriber reads that server-side record, never cart metadata. Silent, idempotent, record-only (no
  // promotion is applied here: the cart total must not change before completion) and bounded to 1.5 s.
  await Promise.all([
    bindFriend({ quick: true }).catch(() => false),
    syncCartReferral(undefined, { recordOnly: true, timeoutMs: 1500 }).catch(() => null),
  ])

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
      return { ok: false, outcome: "refused", message: messageOf(e, "We couldn’t place your order. Review your cart before trying again.") }
    }
    return { ok: false, outcome: "refused", message: "We couldn’t place your order. Review your cart before trying again." }
  }

  const cartCacheTag = await getCacheTag("carts")
  revalidateTag(cartCacheTag)

  if (cartRes?.type === "order") {
    const countryCode =
      cartRes.order.shipping_address?.country_code?.toLowerCase()

    const orderCacheTag = await getCacheTag("orders")
    revalidateTag(orderCacheTag)

    await letGoOf(id)
    redirect(`/${countryCode}/order/${cartRes?.order.id}/confirmed`)
  }

  // Completion-result errors have no HTTP refusal status, so their workflow text is untrusted.
  return { ok: false, outcome: "refused", message: messageOf(cartRes.error, "We couldn’t place your order. Review your cart before trying again.") }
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
