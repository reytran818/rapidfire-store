import "server-only"

import { cache } from "react"
import { getAuthHeaders } from "./cookies"
import { getBuyAgain, getForYou, type BuyAgain, type ForYou } from "./recommendations"

/**
 * Request-scoped (React `cache`) readers for server components: the layout (bag
 * rail) and the home page (rail + "For you") share one backend call each per
 * request. Both resolve with an empty result when signed out or on failure.
 */
/** A personal rail must never hold up the page: give up after this long. */
const BUDGET_MS = 1500

const within = <T>(work: Promise<T>, fallback: T): Promise<T> =>
  Promise.race([
    work,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), BUDGET_MS)),
  ])

export const buyAgainForRequest = cache(async (): Promise<BuyAgain> => {
  const authHeaders = await getAuthHeaders()
  return within(getBuyAgain(authHeaders, { limit: 12 }), { items: [], recent_orders: [] })
})

export const forYouForRequest = cache(async (): Promise<ForYou> => {
  const authHeaders = await getAuthHeaders()
  return within(getForYou({ authHeaders, limit: 12 }), {
    items: [],
    personalized: false,
    based_on: { purchases: false, viewed: false },
  })
})
