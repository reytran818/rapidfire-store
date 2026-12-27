"use server"

import { sdk } from "@lib/config"
import { LOOKUP_UNAVAILABLE, lookupErrors, readLookup, type FoundOrder, type LookupState } from "@lib/util/order-lookup"

/** Where an order is, for somebody who knows its number and its email. Nothing is stored and nobody is signed in by it. */
export async function lookUpOrder(_: LookupState, form: FormData): Promise<LookupState> {
  const body = readLookup(form)
  const errors = lookupErrors(body)
  if (Object.keys(errors).length) return { errors }
  try {
    const { order } = await sdk.client.fetch<{ order: FoundOrder }>("/store/order-lookup", { method: "POST", body, cache: "no-store" })
    return { order }
  } catch (error) {
    const status = (error as { status?: number } | null)?.status
    if (status === 404) return { error: "No match. Check the number and the email you ordered with." }
    if (status === 429) return { error: "Order lookup paused after too many tries. Wait before searching again." }
    return { error: LOOKUP_UNAVAILABLE }
  }
}
