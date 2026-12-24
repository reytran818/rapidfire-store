import { keepBriefly } from "./keep-briefly"

/**
 * How long a product page waits for a secondary rail (Customers also bought, You might also like) before rendering it
 * empty. A first, uncached product page render is answered only once the whole page has rendered (measured on a built
 * server: on a cache MISS the first byte arrives with the last), so a slow rail read held the photo, price and Add to
 * cart. The read itself is not cancelled: it finishes in the background and fills the data cache, so the next render
 * shows the rail. A render that used the fallback is kept only DEGRADED_REVALIDATE_S (15 s, keep-briefly.ts), not the
 * page's 5 minutes, so the rail comes back as soon as the data cache has it (review speed-catalog-pages finding 5).
 * The edge still keeps the HTML its own lifetime (docs/edge-caching.md). Reviews keep their own 1.5 s fetch timeout.
 */
export const RAIL_BUDGET_MS = 1200

const GAVE_UP = Symbol("rail gave up")

export async function withinRailBudget<T>(
  work: Promise<T>,
  fallback: T,
  ms: number = RAIL_BUDGET_MS,
  onGiveUp: () => Promise<unknown> = () => keepBriefly("product rail", { bounded: true })
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<typeof GAVE_UP>((resolve) => {
    timer = setTimeout(() => resolve(GAVE_UP), ms)
  })
  try {
    const result: T | typeof GAVE_UP = await Promise.race([work.catch((): typeof GAVE_UP => GAVE_UP), late])
    if (result !== GAVE_UP) return result as T
    await onGiveUp()
    return fallback
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
