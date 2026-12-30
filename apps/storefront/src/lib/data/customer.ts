"use server"

import { bindFriend, visitFriend } from "@lib/data/friends"
import { sdk } from "@lib/config"
import { withShopperIp } from "@lib/util/shopper-ip"
import { finishPendingSocialLink } from "@lib/social/server"
import { safeReturnTo } from "@lib/social/shared"
import { requestMarketingOptIn } from "./email-preferences"
import medusaError from "@lib/util/medusa-error"
import { messageOf, runAction, type ActionResult } from "@lib/util/action-result"
import { HttpTypes } from "@medusajs/types"
import { FetchError } from "@medusajs/js-sdk"
import { revalidateTag } from "next/cache"
import { redirect } from "next/navigation"
import { PASSWORD_MIN, PASSWORD_RULE } from "@lib/util/password-rule"
import {
  getAuthHeaders,
  getCacheOptions,
  getCacheTag,
  getCartId,
  getPendingCustomer,
  removeAuthToken,
  removeCartId,
  removePendingCustomer,
  setAuthToken,
  setPendingCustomer,
} from "./cookies"

export type CustomerAuthState =
  | { state: "error"; error: string }
  | { state: "verification_required"; email: string }
  | { state: "success" }
  | null

// Requests a verification email for the given customer. The request must be
// authenticated with a token tied to the auth identity (the token returned by
// register or by a login that requires verification).
async function requestVerificationEmail(email: string, token: string) {
  await sdk.auth.verification.request(
    {
      entity_id: email,
      entity_type: "email",
    },
    {
      authorization: `Bearer ${token}`,
    }
  )
}

export const retrieveCustomer =
  async (): Promise<HttpTypes.StoreCustomer | null> => {
    const authHeaders = await getAuthHeaders()

    if (!authHeaders) return null

    const headers = {
      ...authHeaders,
    }

    const next = {
      ...(await getCacheOptions("customers")),
    }

    return await sdk.client
      .fetch<{ customer: HttpTypes.StoreCustomer }>(`/store/customers/me`, {
        method: "GET",
        query: {
          fields: "*orders",
        },
        headers,
        next,
        cache: "force-cache",
      })
      .then(({ customer }) => customer)
      .catch(() => null)
  }

export const updateCustomer = async (
  body: HttpTypes.StoreUpdateCustomer
): Promise<ActionResult<HttpTypes.StoreCustomer>> =>
  runAction(async () => {
    const headers = {
      ...(await getAuthHeaders()),
    }

    const updateRes = await sdk.store.customer
      .update(body, {}, headers)
      .then(({ customer }) => customer)
      .catch(medusaError)

    const cacheTag = await getCacheTag("customers")
    revalidateTag(cacheTag)

    return updateRes
  }, "We could not save your details. Please try again.")

export async function signup(
  _currentState: unknown,
  formData: FormData
): Promise<CustomerAuthState> {
  const password = formData.get("password") as string
  const customerForm = {
    email: formData.get("email") as string,
    first_name: formData.get("first_name") as string,
    last_name: formData.get("last_name") as string,
    phone: formData.get("phone") as string,
  }

  try {
    await withShopperIp(() =>
      sdk.auth.register("customer", "emailpass", {
        email: customerForm.email,
        password,
      })
    )
  } catch (error) {
    const fetchError = error as FetchError
    // An existing identity (for example, an admin user with the same email) is
    // expected and handled: the customer can still log in to link a customer
    // record. Other unauthenticated failures carry no displayable detail.
    // message-ok: compared with a known backend text, never shown
    if (
      fetchError.statusText !== "Unauthorized" ||
      fetchError.message !== "Identity with email already exists"
    ) {
      return { state: "error", error: messageOf(error) }
    }
  }

  // Persist the extra signup fields. The customer record is created during
  // login, which is deferred until after email verification when the backend
  // requires it.
  await setPendingCustomer(customerForm)
  const invitation = formData.get("invitation")
  if (typeof invitation === "string" && invitation.trim()) await visitFriend(invitation.trim()).catch(() => null)

  // Continue by logging in. The login response tells us whether the backend
  // requires email verification — we don't need a storefront-side flag.
  const result = await completeLogin(customerForm.email, password)

  // The "email me news and offers" box (unchecked by default): starts the double opt-in, which emails a
  // confirmation link. Nothing is marketed until it is confirmed. Best effort: the account page offers it again.
  if (result?.state === "success" && formData.get("marketing") === "on") {
    await requestMarketingOptIn()
  }
  return result
}

export async function login(
  _currentState: unknown,
  formData: FormData
): Promise<CustomerAuthState> {
  const email = formData.get("email") as string
  const password = formData.get("password") as string

  const result = await completeLogin(email, password)
  // The page that asked for the sign-in, checkout for example. Only a page of this shop.
  const returnTo = String(formData.get("return_to") ?? "")
  const countryCode = /^\/([a-z]{2})\//.exec(returnTo)?.[1]
  if (result?.state === "success" && countryCode) redirect(safeReturnTo(returnTo, countryCode))
  return result
}

// Logs the customer in and reconciles the customer record. The behavior is
// driven entirely by the backend's login response, so it works whether or not
// email verification is enabled.
async function completeLogin(
  email: string,
  password: string
): Promise<CustomerAuthState> {
  let result: Awaited<ReturnType<typeof sdk.auth.login>>

  try {
    result = await withShopperIp(() =>
      sdk.auth.login("customer", "emailpass", { email, password })
    )
  } catch (error) {
    return { state: "error", error: messageOf(error, (error as FetchError)?.status === 401 ? "Invalid email or password" : undefined) }
  }

  // A `location` is returned by third-party auth providers, which this flow
  // doesn't support.
  if (typeof result === "object" && "location" in result) {
    return {
      state: "error",
      error: "This sign-in method isn’t available. Open Help for account options.",
    }
  }

  // The backend requires email verification and the customer hasn't verified
  // yet. Send the verification email and ask them to check their inbox.
  if (
    typeof result === "object" &&
    "verification_required" in result &&
    result.verification_required
  ) {
    try {
      await requestVerificationEmail(email, result.token)
    } catch {
      // Ignore: the customer can resend from the verification page.
    }
    return { state: "verification_required", email }
  }

  if (typeof result !== "string") {
    return {
      state: "error",
      error: "We couldn’t finish signing you in. Open Help for account options.",
    }
  }

  let token = result

  // The token may not be tied to a customer record yet — right after
  // registration, or after verifying a brand-new account. Ask the backend:
  // `/store/customers/me` rejects tokens without a registered actor, so a
  // failed retrieve means we still need to create the customer, then log in
  // again to obtain a customer-bound token.
  const customerExists = await sdk.store.customer
    .retrieve({}, { authorization: `Bearer ${token}` })
    .then(() => true)
    .catch(() => false)

  if (!customerExists) {
    const pending = await getPendingCustomer()

    try {
      await sdk.store.customer.create(
        {
          email,
          first_name: pending?.first_name,
          last_name: pending?.last_name,
          phone: pending?.phone,
        },
        {},
        { authorization: `Bearer ${token}` }
      )

      token = (await withShopperIp(() =>
        sdk.auth.login("customer", "emailpass", {
          email,
          password,
        })
      )) as string
    } catch (error) {
      return { state: "error", error: messageOf(error) }
    }

    await removePendingCustomer()
  }

  await setAuthToken(token)
  await bindFriend().catch(() => false)

  // The shopper came from "Continue with Google / Apple" and was asked to prove the account with its
  // password first: attach that identity now (src/lib/social/server.ts). Never fails the sign-in.
  await finishPendingSocialLink(token)

  const customerCacheTag = await getCacheTag("customers")
  revalidateTag(customerCacheTag)

  // The sign-in worked, so it is reported as success whatever happens to the bag (as in the Google / Apple callback).
  // transferCart returns a failure instead of throwing; the guest bag then simply stays the shopper's current bag. The cart of another
  // account does not stay.
  await transferCart()

  return { state: "success" }
}

// Confirms a customer's email using the token from the verification link.
//
// The confirm route doesn't require authentication, so this works even when the
// customer opens the link on a different device than the one they signed up on.
export async function confirmEmailVerification(
  token: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await sdk.auth.verification.confirm({ code: token })
    return { success: true }
  } catch (error) {
    return { success: false, error: messageOf(error) }
  }
}

export type ClaimAccountState =
  | { state: "error"; error: string }
  | { state: "sent"; email: string }
  | null

/**
 * "Claim your account" for customers migrated from the old store, who have no
 * password. Asks Medusa for a password reset token for the email. The response
 * is the same whether or not the email is known, so it cannot be used to probe
 * which emails have accounts. The token is delivered by the notification
 * provider; without one (local development) the backend only logs it.
 */
export async function requestAccountClaim(
  _currentState: unknown,
  formData: FormData
): Promise<ClaimAccountState> {
  const email = String(formData.get("email") ?? "")
    .trim()

  if (!email) {
    return { state: "error", error: "Enter the email address of your account." }
  }

  try {
    await withShopperIp(() =>
      sdk.auth.resetPassword("customer", "emailpass", {
        identifier: email,
      })
    )
  } catch (error) {
    return {
      state: "error",
      error: messageOf(error, "We could not send the link. Please try again."),
    }
  }

  return { state: "sent", email }
}

export type ResetPasswordState = { state: "error"; error: string } | null

/**
 * Sets the new password with the token from the claim / reset link, then signs
 * the customer in and sends them to their account.
 */
export async function resetCustomerPassword(
  _currentState: unknown,
  formData: FormData
): Promise<ResetPasswordState> {
  const token = String(formData.get("token") ?? "")
  const email = String(formData.get("email") ?? "")
    .trim()
  const countryCode = String(formData.get("country_code") ?? "us")
  const password = String(formData.get("password") ?? "")
  const confirmation = String(formData.get("password_confirmation") ?? "")

  if (!token || !email) {
    return {
      state: "error",
      error: "This link is incomplete. Request a new one.",
    }
  }

  if (password.length < PASSWORD_MIN) {
    return {
      state: "error",
      error: PASSWORD_RULE,
    }
  }

  if (password !== confirmation) {
    return { state: "error", error: "Passwords don’t match. Enter the same password twice." }
  }

  try {
    await withShopperIp(() =>
      sdk.auth.updateProvider(
        "customer",
        "emailpass",
        { email, password },
        token
      )
    )
  } catch (error) {
    const fetchError = error as FetchError
    return {
      state: "error",
      error:
        fetchError.status === 401
          ? "This link has expired or was already used. Request a new one."
          : messageOf(error, "We could not set your password."),
    }
  }

  // Sign in with the new password. If that does not work out (for example the
  // email still needs verification) the account page shows the sign-in form.
  await completeLogin(email, password)

  redirect(`/${countryCode}/account`)
}

export async function signout(countryCode: string) {
  // A failed logout call must not keep the shopper signed in here: the local token is removed either way.
  await sdk.auth.logout().catch(() => null)

  await removeAuthToken()

  const customerCacheTag = await getCacheTag("customers")
  revalidateTag(customerCacheTag)

  await removeCartId()

  const cartCacheTag = await getCacheTag("carts")
  revalidateTag(cartCacheTag)

  redirect(`/${countryCode}/account`)
}

/**
 * The sign-in ran out while the shopper was at checkout (it lasts a day), and only its account can change this cart. The cart stays
 * in this browser, and they come back to `page` afterwards (`safeReturnTo` judges it there).
 */
export async function signInAgain(page: string) {
  await removeAuthToken()
  revalidateTag(await getCacheTag("customers"))
  const countryCode = /^\/([a-z]{2})\//.exec(page)?.[1] ?? "us"
  redirect(`/${countryCode}/account?returnTo=${encodeURIComponent(page)}`)
}

/**
 * Gives the cart of this browser to the account that is signed in. When somebody else's sign-in ran out here, the cart is still theirs:
 * the backend answers as if there was none (`ofAnotherAccount` in its lib/data-requests/routes.ts), and this browser lets go of it.
 */
export async function transferCart() {
  const cartId = await getCartId()

  if (!cartId) {
    return
  }

  return runAction(async () => {
    const headers = await getAuthHeaders()

    try {
      await sdk.store.cart.transferCart(cartId, {}, headers)
    } catch (error) {
      if ((error as { status?: unknown } | null)?.status !== 404) throw error
      await removeCartId()
    }

    const cartCacheTag = await getCacheTag("carts")
    revalidateTag(cartCacheTag)
  })
}

export const addCustomerAddress = async (
  currentState: Record<string, unknown>,
  formData: FormData
): Promise<{ success: boolean; error: string | null }> => {
  const isDefaultBilling = (currentState.isDefaultBilling as boolean) || false
  const isDefaultShipping = (currentState.isDefaultShipping as boolean) || false

  const address = {
    first_name: formData.get("first_name") as string,
    last_name: formData.get("last_name") as string,
    company: formData.get("company") as string,
    address_1: formData.get("address_1") as string,
    address_2: formData.get("address_2") as string,
    city: formData.get("city") as string,
    postal_code: formData.get("postal_code") as string,
    province: formData.get("province") as string,
    country_code: formData.get("country_code") as string,
    phone: formData.get("phone") as string,
    is_default_billing: isDefaultBilling,
    is_default_shipping: isDefaultShipping,
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  return sdk.store.customer
    .createAddress(address, {}, headers)
    .then(async () => {
      const customerCacheTag = await getCacheTag("customers")
      revalidateTag(customerCacheTag)
      return { success: true, error: null }
    })
    .catch((err) => {
      return { success: false, error: messageOf(err, "We could not save that address. Please try again.") }
    })
}

export const deleteCustomerAddress = async (
  addressId: string
): Promise<ActionResult> =>
  runAction(async () => {
    const headers = {
      ...(await getAuthHeaders()),
    }

    await sdk.store.customer.deleteAddress(addressId, headers).catch(medusaError)

    const customerCacheTag = await getCacheTag("customers")
    revalidateTag(customerCacheTag)
  }, "We could not remove that address. Please try again.")

export const updateCustomerAddress = async (
  currentState: Record<string, unknown>,
  formData: FormData
): Promise<{ success: boolean; error: string | null }> => {
  const addressId =
    (currentState.addressId as string) || (formData.get("addressId") as string)

  if (!addressId) {
    return { success: false, error: "Address ID is required" }
  }

  const address = {
    first_name: formData.get("first_name") as string,
    last_name: formData.get("last_name") as string,
    company: formData.get("company") as string,
    address_1: formData.get("address_1") as string,
    address_2: formData.get("address_2") as string,
    city: formData.get("city") as string,
    postal_code: formData.get("postal_code") as string,
    province: formData.get("province") as string,
    country_code: formData.get("country_code") as string,
  } as HttpTypes.StoreUpdateCustomerAddress

  const phone = formData.get("phone") as string

  if (phone) {
    address.phone = phone
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  return sdk.store.customer
    .updateAddress(addressId, address, {}, headers)
    .then(async () => {
      const customerCacheTag = await getCacheTag("customers")
      revalidateTag(customerCacheTag)
      return { success: true, error: null }
    })
    .catch((err) => {
      return { success: false, error: messageOf(err, "We could not save that address. Please try again.") }
    })
}
