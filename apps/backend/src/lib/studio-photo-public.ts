import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

/** Defense for the unreleased v1 metadata format, including nested cart/order product projections. */
export function hidePrivatePhotos(value: unknown): unknown {
  // Respect normal JSON serialization (especially money wrappers and Date/toJSON).
  // Copying class properties into plain objects would change unrelated API values.
  const json = JSON.stringify(value, (key, item) => {
    if (key === "product_photos") return undefined
    // Category hero provenance written by apply-category-heroes-demo-store.ts (previous address, digests): staff only.
    if (key === "hero_image_demo_store") return undefined
    if (key === "product_photo_dimensions") {
      return Array.isArray(item) ? item.flatMap((entry) => {
        if (!entry || typeof entry.url !== "string" || !Number.isSafeInteger(entry.width) || entry.width <= 0 || !Number.isSafeInteger(entry.height) || entry.height <= 0) return []
        return [{ url: entry.url, width: entry.width, height: entry.height }]
      }) : []
    }
    return item
  })
  return json === undefined ? undefined : JSON.parse(json)
}

export function publicPhotoResponse(_req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body) => json(hidePrivatePhotos(body))
  next()
}

export const studioPhotoPublicRoutes = [{ matcher: "/store/*", middlewares: [publicPhotoResponse] }]
