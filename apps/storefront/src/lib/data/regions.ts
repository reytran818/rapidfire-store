"use server"

import { sdk } from "@lib/config"
import { HttpTypes } from "@medusajs/types"

// action-throws-ok: read for server components, which render the error boundary
export const listRegions = async (signal?: AbortSignal) => {
  // Regions are the same for every shopper: a fixed tag, no cookie read (this runs while rendering the static catalog).
  const next = { revalidate: 3600, tags: ["regions"] }

  return await sdk.client
    .fetch<{ regions: HttpTypes.StoreRegion[] }>(`/store/regions`, {
      method: "GET",
      next,
      cache: "force-cache",
      ...(signal ? { signal } : {}),
    })
    .then(({ regions }) => regions)
}

// action-throws-ok: read for server components, which render the error boundary
export const retrieveRegion = async (id: string) => {
  const next = { revalidate: 3600, tags: [["regions", id].join("-")] }

  return await sdk.client
    .fetch<{ region: HttpTypes.StoreRegion }>(`/store/regions/${id}`, {
      method: "GET",
      next,
      cache: "force-cache",
    })
    .then(({ region }) => region)
}

const regionMap = new Map<string, HttpTypes.StoreRegion>()

// action-throws-ok: read for server components; a backend outage should reach the error page
export const getRegion = async (countryCode: string, signal?: AbortSignal) => {
  if (regionMap.has(countryCode)) {
    return regionMap.get(countryCode)
  }

  const regions = await listRegions(signal)

  if (!regions) {
    return null
  }

  regions.forEach((region) => {
    region.countries?.forEach((c) => {
      regionMap.set(c?.iso_2 ?? "", region)
    })
  })

  const region = countryCode
    ? regionMap.get(countryCode)
    : regionMap.get("us")

  return region
}
