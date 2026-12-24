import { Metadata } from "next"
import { notFound } from "next/navigation"
import { cache } from "react"
import { listProducts } from "@lib/data/products"
import { getRegion } from "@lib/data/regions"
import ProductTemplate from "@modules/products/templates"
import { pageMetadata } from "@lib/seo/metadata"
import { productShareImage } from "@lib/seo/share-image"
import { siteOrigin } from "@lib/seo/site"
import { prettifySlug, ProductWithStrain } from "@lib/util/strain"
import { readCatalog } from "@lib/util/catalog-read"

// listProducts defaults plus the strain profile and categories the lab readout needs.
const PRODUCT_FIELDS =
  "id,handle,title,subtitle,description,thumbnail,variants.id,variants.title,variants.manage_inventory,variants.allow_backorder,*variants.calculated_price,+variants.inventory_quantity,*variants.images,*variants.options,*variants,+metadata,+tags,*images,*strain_profile,*categories"

/**
 * The region and the product in one bounded, retried read (lib/util/catalog-read.ts). A backend that stays down
 * through every attempt throws, so this page is not stored and ./error.tsx shows an honest "try again" page.
 * Metadata and page share one read per request (React cache), so a cold render asks the backend once.
 */
const readProduct = cache(async (countryCode: string, handle: string) => {
  return readCatalog(async (signal) => {
    const region = await getRegion(countryCode, signal)
    if (!region) return { region: null, product: null }
    const product = await listProducts({
      countryCode,
      queryParams: { handle, fields: PRODUCT_FIELDS },
      // The page is one copy for every shopper: the anonymous price context, never the sign-in token.
      anonymous: true,
      signal,
    }).then(({ response }) => response.products[0] ?? null)
    return { region, product }
  })
})

// No searchParams here on purpose: reading them would make the page dynamic. A `?v_id=` link is applied by the
// product detail after hydration (modules/products/components/product-detail).
type Props = {
  params: Promise<{ countryCode: string; handle: string }>
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const params = await props.params
  const { handle } = params
  const { region, product } = await readProduct(params.countryCode, handle)

  if (!region || !product) {
    notFound()
  }

  const typed = product as ProductWithStrain
  const profile = typed.strain_profile
  const brand = profile?.brands?.[0] ? prettifySlug(profile.brands[0]) : null
  // Staff-written subtitle or description first (they are reviewed copy); otherwise only facts from the catalog.
  const description =
    product.subtitle?.trim() ||
    product.description?.trim() ||
    [
      product.title,
      brand ? `by ${brand}` : null,
      profile?.strain_type && profile.strain_type !== "-" ? `${profile.strain_type} strain` : null,
    ]
      .filter(Boolean)
      .join(" ") + ". Shop at Rapid Fire. Adults 21 and older only."

  return pageMetadata({
    title: product.title,
    description,
    path: `/${params.countryCode}/products/${handle}`,
    image: productShareImage({
      countryCode: params.countryCode,
      handle,
      thumbnail: product.thumbnail ?? product.images?.[0]?.url ?? null,
      metadata: product.metadata,
      origin: siteOrigin(),
    }),
  })
}

export default async function ProductPage(props: Props) {
  const params = await props.params
  const { region, product: pricedProduct } = await readProduct(params.countryCode, params.handle)

  if (!region || !pricedProduct) {
    notFound()
  }

  return (
    <ProductTemplate
      product={pricedProduct as ProductWithStrain}
      region={region}
      countryCode={params.countryCode}
    />
  )
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
