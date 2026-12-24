import { buildFaq, faqEntries, faqHasPlaceholder } from "@lib/content/faq"
import { getFaqFeatures } from "@lib/content/features"
import { faqLd } from "@lib/seo/json-ld"
import { pageMetadata } from "@lib/seo/metadata"
import ContentPage from "@modules/content/content-page"
import FaqList from "@modules/content/faq-list"
import JsonLd from "@modules/seo/json-ld"
import { Metadata } from "next"

type Props = { params: Promise<{ countryCode: string }> }

const TITLE = "Help and FAQ"
const DESCRIPTION = "Answers about ordering, paying, shipping and reviews at Rapid Fire. Adults 21 and older only."

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { countryCode } = await props.params
  const groups = buildFaq(await getFaqFeatures(countryCode))
  // Stays out of search results until the owner has replaced every placeholder.
  return pageMetadata({ title: TITLE, description: DESCRIPTION, path: `/${countryCode}/help`, noindex: faqHasPlaceholder(groups) })
}

/** Help / FAQ (parity M5): answers only for facts the store's code establishes; the rest are visible placeholders. */
export default async function HelpPage(props: Props) {
  const { countryCode } = await props.params
  const groups = buildFaq(await getFaqFeatures(countryCode))
  return (
    <>
      <ContentPage title={TITLE} intro="Ordering, paying and shipping." sections={[]}>
        <FaqList groups={groups} />
      </ContentPage>
      <JsonLd data={faqLd(faqEntries(groups))} />
    </>
  )
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
