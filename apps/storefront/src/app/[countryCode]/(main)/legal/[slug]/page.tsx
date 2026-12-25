import { LEGAL_PAGES, legalSections } from "@lib/content/legal"
import { sectionsHavePlaceholder } from "@lib/content/placeholder"
import { getTrackingConfig } from "@lib/tracking/config"
import { privacyFacts } from "@lib/tracking/privacy-facts"
import { pageMetadata } from "@lib/seo/metadata"
import ContentPage from "@modules/content/content-page"
import { Metadata } from "next"
import { notFound } from "next/navigation"

type Props = { params: Promise<{ countryCode: string; slug: string }> }


export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug, countryCode } = await props.params
  const page = LEGAL_PAGES.find((p) => p.slug === slug)
  const sections = legalSections(slug, privacyFacts(getTrackingConfig()))
  if (!page || !sections) return { title: "Legal", robots: { index: false, follow: false } }
  return pageMetadata({
    title: page.label,
    description: page.intro,
    path: `/${countryCode}/legal/${slug}`,
    // Counsel's text is not in yet: keep the page out of search results until every placeholder is replaced.
    noindex: sectionsHavePlaceholder(sections),
  })
}

/**
 * Legal page (parity C5). The structure is ready (terms, privacy with the CPRA sections including "Do Not Sell or
 * Share", shipping and returns, age policy); the words are counsel's. Every placeholder is visible on the page.
 */
export default async function LegalPage(props: Props) {
  const { slug } = await props.params
  const page = LEGAL_PAGES.find((p) => p.slug === slug)
  const sections = legalSections(slug, privacyFacts(getTrackingConfig()))
  if (!page || !sections) notFound()
  return <ContentPage title={page.label} intro={page.intro} sections={sections} />
}

// Edge-cached catalog page (docs/edge-caching.md): built once per known legal slug, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
// The middleware answers any other address below /legal with a 404 that nothing stores (isUnknownLegalAddress), so a
// crawler or attacker cannot grow the page cache with random addresses. Never `dynamicParams = false` instead: every
// catalog change drops the stored copy of this page (its menu shows the catalog), and Next then answers 404 for the
// real addresses too, until the shop restarts.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => {
  const countries = (process.env.CLOUDFLARE_PURGE_COUNTRIES || process.env.NEXT_PUBLIC_DEFAULT_REGION || "us")
    .split(",")
    .map((c) => c.trim().toLowerCase())
    .filter((c) => /^[a-z]{2}$/.test(c))
  return countries.flatMap((countryCode) => LEGAL_PAGES.map((p) => ({ countryCode, slug: p.slug })))
}
