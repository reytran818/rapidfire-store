import { buildAbout } from "@lib/content/about"
import { getFaqFeatures } from "@lib/content/features"
import { sectionsHavePlaceholder } from "@lib/content/placeholder"
import { getCatalogMeta } from "@lib/data/catalog"
import { pageMetadata } from "@lib/seo/metadata"
import ContentPage from "@modules/content/content-page"
import { Metadata } from "next"

type Props = { params: Promise<{ countryCode: string }> }

const TITLE = "About Rapid Fire"
const DESCRIPTION = "How Rapid Fire works: browse the menu, check out as a guest or with an account, and confirm you are 21 or older."

async function sections(countryCode: string) {
  const [meta, features] = await Promise.all([getCatalogMeta().catch(() => null), getFaqFeatures(countryCode)])
  return buildAbout({
    categories: (meta?.categories ?? []).filter((c) => !c.parentId).map((c) => c.name),
    payments: features.payments,
    contact: features.contact,
  })
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { countryCode } = await props.params
  const ready = !sectionsHavePlaceholder(await sections(countryCode))
  return pageMetadata({ title: TITLE, description: DESCRIPTION, path: `/${countryCode}/about`, noindex: !ready })
}

/** About (parity M4): facts the store itself establishes; the story and the licence are the owner's placeholders. */
export default async function AboutPage(props: Props) {
  const { countryCode } = await props.params
  return <ContentPage editorialSplit title={TITLE} sections={await sections(countryCode)} />
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
