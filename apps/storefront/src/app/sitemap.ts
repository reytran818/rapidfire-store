import { sectionsHavePlaceholder } from "@lib/content/placeholder"
import { buildAbout } from "@lib/content/about"
import { buildFaq, faqHasPlaceholder } from "@lib/content/faq"
import { LEGAL_PAGES, legalSections } from "@lib/content/legal"
import { getFaqFeatures } from "@lib/content/features"
import { getCatalogMeta, listCatalog } from "@lib/data/catalog"
import { buildSitemap } from "@lib/seo/sitemap"
import { defaultCountry } from "@lib/seo/site"
import type { MetadataRoute } from "next"

// /sitemap.xml: catalog, brands, categories (with their tiers) and content pages that are ready. Regenerated at
// most hourly and whenever the catalog cache is revalidated (the catalog fetches are tagged "catalog"/"categories").
// A content page still holding a placeholder is noindex and left out. Private routes never appear.
export const revalidate = 3600

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const country = defaultCountry()
  const [meta, items] = await Promise.all([
    getCatalogMeta().catch(() => null),
    listCatalog(country).catch(() => []),
  ])
  const brandsWithProducts = new Map<string, true>()
  items.forEach((i) => i.brands.forEach((b) => brandsWithProducts.set(b.slug, true)))

  // Same inputs as the pages themselves, so the sitemap lists a page exactly when the page is indexable.
  const features = await getFaqFeatures(country)
  // /deals is a public catalog-style page (lane B); it carries its own metadata.
  const contentPaths: string[] = ["/deals"]
  if (!sectionsHavePlaceholder(buildAbout({ categories: [], payments: features.payments, contact: features.contact }))) {
    contentPaths.push("/about")
  }
  if (!faqHasPlaceholder(buildFaq(features))) contentPaths.push("/help")
  for (const page of LEGAL_PAGES) {
    const sections = legalSections(page.slug)
    if (sections && !sectionsHavePlaceholder(sections)) contentPaths.push(`/legal/${page.slug}`)
  }

  return buildSitemap({
    country,
    products: items.map((i) => ({ handle: i.handle })),
    brands: Array.from(brandsWithProducts.keys()).map((slug) => ({ slug })),
    categories: (meta?.categories ?? []).map((c) => ({ handle: c.handle, tiers: c.tiers })),
    contentPaths,
  })
}
