"use server"

import { sdk } from "@lib/config"
import { fetchEnabledSocialProviders, getPendingSocialLink } from "@lib/social/server"
import { isSocialProvider } from "@lib/social/shared"
import type { SignInMethodsView, SocialProvider, SocialProviderFlags } from "@lib/social/shared"
import { revalidatePath } from "next/cache"
import { getAuthHeaders } from "./cookies"
import { messageOf } from "@lib/util/action-result"

export async function getEnabledSocialProviders(): Promise<SocialProviderFlags> {
  return fetchEnabledSocialProviders()
}

/** The provider and email the shopper was told to sign in for, if this browser has a pending link. */
export async function getPendingLinkNotice(): Promise<{ provider: SocialProvider; email: string } | null> {
  const pending = await getPendingSocialLink()
  return pending ? { provider: pending.provider, email: pending.email } : null
}

export async function getSignInMethods(): Promise<SignInMethodsView | null> {
  const headers = await getAuthHeaders()
  if (!("authorization" in headers)) {
    return null
  }
  try {
    return await sdk.client.fetch<SignInMethodsView>("/store/customers/me/sign-in-methods", {
      method: "GET",
      headers,
      cache: "no-store",
    })
  } catch {
    return null
  }
}

export type UnlinkState = { ok: boolean; message: string } | null

export async function unlinkSignInMethod(_state: UnlinkState, formData: FormData): Promise<UnlinkState> {
  const provider = String(formData.get("provider") ?? "")
  if (!isSocialProvider(provider)) {
    return { ok: false, message: "Unknown sign-in method." }
  }
  const headers = await getAuthHeaders()
  try {
    await sdk.client.fetch(`/store/customers/me/sign-in-methods/${provider}`, { method: "DELETE", headers })
  } catch (error) {
    return { ok: false, message: messageOf(error, "We could not remove that sign-in method.") }
  }
  revalidatePath("/[countryCode]/account/profile", "page")
  return { ok: true, message: "Removed." }
}
