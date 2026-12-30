import FriendWelcome from "@modules/account/components/refer/welcome"
import { Metadata } from "next"
import { Suspense } from "react"

import { getContact } from "@lib/data/shop-info"
import { organizationLd, websiteLd } from "@lib/seo/json-ld"
import { pageMetadata } from "@lib/seo/metadata"
import { SITE_DESCRIPTION } from "@lib/seo/site"
import Menu from "@modules/home/templates/menu"
import Testimonials from "@modules/reviews/testimonials"
import JsonLd from "@modules/seo/json-ld"

export async function generateMetadata(props: {
  params: Promise<{ countryCode: string }>
}): Promise<Metadata> {
  const { countryCode } = await props.params
  return pageMetadata({
    absoluteTitle: "Rapid Fire | Premium cannabis, delivered",
    description: SITE_DESCRIPTION,
    path: `/${countryCode}`,
  })
}

export default async function Home(props: {
  params: Promise<{ countryCode: string }>
}) {
  const { countryCode } = await props.params
  const contact = await getContact()
  const href = (id: string) => contact.channels.find((c) => c.id === id)?.href
  return (
    <>
      <JsonLd
        data={organizationLd({
          contact: { telephone: href("phone")?.replace(/^tel:/, "") ?? null, email: href("email")?.replace(/^mailto:/, "") ?? null },
        })}
      />
      <JsonLd data={websiteLd()} />
      <FriendWelcome />
      <Menu countryCode={countryCode} />
      {/* Streamed with a short timeout: the backend never holds the home page back. */}
      <Suspense fallback={null}>
        <Testimonials />
      </Suspense>
    </>
  )
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
