"use server"

import { sdk } from "@lib/config"
import { productQueryTags } from "@lib/revalidation/catalog"
import { HttpTypes } from "@medusajs/types"
import { getAuthHeaders, getCacheOptions } from "./cookies"
import { getRegion, retrieveRegion } from "./regions"

type ProductListQueryParams = (HttpTypes.FindParams &
  HttpTypes.StoreProductListParams) & {
  options?: string[]
  option_value_id?: string | string[]
}

// action-throws-ok: read for server components; a missing region is a programming error
export const listProducts = async ({
  pageParam = 1,
  queryParams,
  countryCode,
  regionId,
  anonymous = false,
  signal,
}: {
  pageParam?: number
  queryParams?: ProductListQueryParams
  countryCode?: string
  regionId?: string
  /**
   * Fetch without the customer's auth token, so prices are the anonymous price
   * context (no customer-group price lists). Required for anything answered
   * with a public, shared cache header (e.g. /api/product-detail).
   */
  anonymous?: boolean
  /** Ends the backend read (lib/util/catalog-read.ts); a fresh signal also skips Next's request de-duplication. */
  signal?: AbortSignal
}): Promise<{
  response: { products: HttpTypes.StoreProduct[]; count: number }
  nextPage: number | null
  queryParams?: ProductListQueryParams
}> => {
  if (!countryCode && !regionId) {
    throw new Error("Country code or region ID is required")
  }

  const limit = queryParams?.limit || 12
  const _pageParam = Math.max(pageParam, 1)
  const offset = _pageParam === 1 ? 0 : (_pageParam - 1) * limit

  let region: HttpTypes.StoreRegion | undefined | null

  if (countryCode) {
    region = await getRegion(countryCode, signal)
  } else {
    region = await retrieveRegion(regionId!)
  }

  if (!region) {
    return {
      response: { products: [], count: 0 },
      nextPage: null,
    }
  }

  const headers = anonymous ? {} : { ...(await getAuthHeaders()) }

  // Stable catalog tags allow backend events to expire every pricing context.
  // Keep the cookie tag for existing shopper actions and the TTL as a safety net.
  const shopperCache = anonymous ? {} : await getCacheOptions("products")
  const next = {
    revalidate: 60,
    tags: [...productQueryTags(queryParams ?? {}), ...(shopperCache.tags ?? [])],
  }

  return sdk.client
    .fetch<{ products: HttpTypes.StoreProduct[]; count: number }>(
      `/store/products`,
      {
        method: "GET",
        query: {
          limit,
          offset,
          region_id: region?.id,
          fields:
            "*variants.calculated_price,+variants.inventory_quantity,*variants.images,*variants.options,+metadata,+tags,",
          ...queryParams,
        },
        headers,
        next,
        cache: "force-cache",
        ...(signal ? { signal } : {}),
      }
    )
    .then(({ products, count }) => {
      const nextPage = count > offset + limit ? pageParam + 1 : null

      return {
        response: {
          products,
          count,
        },
        nextPage: nextPage,
        queryParams,
      }
    })
}

