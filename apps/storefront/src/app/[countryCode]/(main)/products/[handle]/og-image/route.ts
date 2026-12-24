import { NextResponse } from "next/server"
import { listProducts } from "@lib/data/products"
import { getRegion } from "@lib/data/regions"
import { flattenOgImage } from "@lib/seo/og-image"
import { productPhotoSize } from "@lib/util/product-photo"

// Share image (1200 x 630 JPEG) for a product whose thumbnail is a cut-out: the cut-out on the light surface.
// Anything else is 404; the product page only points here for a cut-out (lib/seo/share-image.ts).
export async function GET(
  _req: Request,
  props: { params: Promise<{ countryCode: string; handle: string }> }
) {
  const { countryCode, handle } = await props.params
  const notFound = () => new NextResponse("Not found", { status: 404 })

  const region = await getRegion(countryCode)
  if (!region) return notFound()

  const product = await listProducts({
    countryCode,
    queryParams: { handle, fields: "id,handle,thumbnail,+metadata" },
  }).then(({ response }) => response.products[0])

  const thumbnail = product?.thumbnail ?? null
  if (!thumbnail || !productPhotoSize(thumbnail, product?.metadata)) return notFound()

  const source = await fetch(thumbnail, { cache: "force-cache" })
  if (!source.ok) return notFound()

  const jpeg = await flattenOgImage(Buffer.from(await source.arrayBuffer()))
  return new NextResponse(new Uint8Array(jpeg), {
    headers: {
      "content-type": "image/jpeg",
      "cache-control": "public, max-age=3600, s-maxage=86400",
    },
  })
}
