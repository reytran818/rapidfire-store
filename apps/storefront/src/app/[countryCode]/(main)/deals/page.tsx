import { Metadata } from "next"
import { notFound } from "next/navigation"

import { listDeals } from "@lib/data/deals-public"
import { getRegion } from "@lib/data/regions"
import { pageMetadata } from "@lib/seo/metadata"
import DealsTemplate from "@modules/deals/templates"
import { getLeadDealPhotos } from "@modules/deals/templates/deal-list-preview"

export async function generateMetadata(props: {
  params: Promise<{ countryCode: string }>
}): Promise<Metadata> {
  const { countryCode } = await props.params
  return pageMetadata({
    title: "Deals",
    description:
      "Mix and match bundles: pick your own strains and products and pay one bundle price.",
    path: `/${countryCode}/deals`,
  })
}

export default async function DealsPage(props: {
  params: Promise<{ countryCode: string }>
}) {
  const { countryCode } = await props.params
  const region = await getRegion(countryCode)

  if (!region) {
    notFound()
  }

  const deals = await listDeals({ strict: true })
  const leadPhotos = await getLeadDealPhotos(deals[0])
  return <DealsTemplate countryCode={countryCode} deals={deals} leadPhotos={leadPhotos} />
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
