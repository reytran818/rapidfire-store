import { Metadata } from "next"
import { notFound } from "next/navigation"

import { getRegion } from "@lib/data/regions"
import { pageMetadata } from "@lib/seo/metadata"
import { listingRobots } from "@lib/data/catalog-query"
import StoreTemplate from "@modules/store/templates"

export async function generateMetadata(props: {
  params: Promise<{ countryCode: string }>
}): Promise<Metadata> {
  const { countryCode } = await props.params
  return pageMetadata({
    title: "Shop all",
    description:
      "Browse every Rapid Fire product, filterable by strain type, brand and tier.",
    path: `/${countryCode}/store`,
    ...(await listingRobots(countryCode, "all")),
  })
}

export default async function StorePage(props: {
  params: Promise<{ countryCode: string }>
}) {
  const { countryCode } = await props.params
  const region = await getRegion(countryCode)

  if (!region) {
    notFound()
  }

  return <StoreTemplate countryCode={countryCode} />
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
