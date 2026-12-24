import { productPhotoSize } from "@lib/util/product-photo"

// The image a shared product link shows. A cut-out thumbnail is flattened on the light surface by the product's
// og-image route (lib/seo/og-image.ts); any other photo is shared as it is. Pure: no image work here.
export function productShareImage(input: {
  countryCode: string
  handle: string
  thumbnail: string | null
  metadata: Record<string, unknown> | null | undefined
  origin: string
}): string | null {
  const { countryCode, handle, thumbnail, metadata, origin } = input
  if (!thumbnail) return null
  if (productPhotoSize(thumbnail, metadata)) {
    return `${origin}/${countryCode}/products/${handle}/og-image`
  }
  return thumbnail
}
