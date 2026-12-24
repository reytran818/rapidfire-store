import { MedusaError } from "@medusajs/framework/utils"
import { TokenSpec } from "./chains"

export type FetchFn = typeof fetch

const CMC_QUOTES_URL = "https://pro-api.coinmarketcap.com/v1/cryptocurrency/quotes/latest"
const CACHE_TTL_MS = 60_000
const REQUEST_TIMEOUT_MS = 8_000

type CacheEntry = { price: number; at: number }
const cache = new Map<string, CacheEntry>()

export function clearPriceCache(): void {
  cache.clear()
}

type CmcEntry = { quote?: { USD?: { price?: number | null } } }
type CmcResponse = {
  status?: { error_code?: number; error_message?: string | null }
  data?: Record<string, CmcEntry | CmcEntry[] | undefined>
}

function extractPrice(entry: CmcEntry | CmcEntry[] | undefined): number | null {
  const first = Array.isArray(entry) ? entry[0] : entry
  const price = first?.quote?.USD?.price
  return typeof price === "number" && Number.isFinite(price) && price > 0 ? price : null
}

/**
 * USD price of one whole coin from CoinMarketCap (same source as the original
 * app, /api/crypto). Cached for 60 seconds. Throws when no price is available;
 * callers must never fall back to a made-up rate.
 */
export async function fetchUsdPrice(
  token: TokenSpec,
  apiKey: string | undefined,
  fetchFn: FetchFn = fetch,
  now: () => number = Date.now
): Promise<number> {
  if (token.usdPegged) {
    return 1
  }
  if (!apiKey) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "CMC_API_KEY is not configured")
  }
  const symbols = token.cmcSymbols ?? [token.symbol]
  const cacheKey = symbols.join(",")
  const cached = cache.get(cacheKey)
  if (cached && now() - cached.at < CACHE_TTL_MS) {
    return cached.price
  }

  // One request per symbol: CMC rejects the whole call if any symbol is unknown.
  let lastError = `No CoinMarketCap price for ${symbols.join("/")}`
  for (const symbol of symbols) {
    try {
      const response = await fetchFn(
        `${CMC_QUOTES_URL}?symbol=${encodeURIComponent(symbol)}&convert=USD`,
        {
          headers: { "X-CMC_PRO_API_KEY": apiKey, Accept: "application/json" },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }
      )
      if (!response.ok) {
        lastError = `CoinMarketCap returned HTTP ${response.status}`
        continue
      }
      const body = (await response.json()) as CmcResponse
      if (body.status?.error_code) {
        lastError = `CoinMarketCap error: ${body.status.error_message ?? body.status.error_code}`
        continue
      }
      const price = extractPrice(body.data?.[symbol])
      if (price !== null) {
        cache.set(cacheKey, { price, at: now() })
        return price
      }
    } catch (error) {
      lastError = `CoinMarketCap request failed: ${(error as Error).message}`
    }
  }
  throw new MedusaError(MedusaError.Types.INVALID_DATA, lastError)
}
