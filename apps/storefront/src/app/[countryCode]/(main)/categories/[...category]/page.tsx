import { Metadata } from "next"
import { notFound } from "next/navigation"

import { getCategoryByHandle } from "@lib/data/categories"
import { breadcrumbLd } from "@lib/seo/json-ld"
import { pageMetadata } from "@lib/seo/metadata"
import { listingRobots } from "@lib/data/catalog-query"
import { parseScope } from "@lib/util/catalog-page"
import JsonLd from "@modules/seo/json-ld"
import CategoryTemplate from "@modules/categories/templates"

type Props = {
  params: Promise<{ category: string[]; countryCode: string }>
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const params = await props.params
  try {
    const productCategory = await getCategoryByHandle(params.category)

    const name = productCategory.name
    const path = `/${params.countryCode}/categories/${params.category.join("/")}`
    const scope = parseScope(`category:${productCategory.handle}`)
    // A degraded listing (slow backend) is never indexed: catalog-query.ts listingRobots.
    const robots = scope ? await listingRobots(params.countryCode, scope) : {}

    // Every filter and tier link (`?tier=`, brand, format, sort) canonicalises to the plain category page: the page is
    // rendered once for everybody, so it cannot read the query string.
    return pageMetadata({
      title: name,
      description: productCategory.description || `Shop ${name} at Rapid Fire.`,
      path,
      ...robots,
    })
  } catch {
    notFound()
  }
}

export default async function CategoryPage(props: Props) {
  const params = await props.params

  const productCategory = await getCategoryByHandle(params.category)

  if (!productCategory) {
    notFound()
  }

  return (
    <>
      <JsonLd
        data={breadcrumbLd([
          { name: "Menu", path: `/${params.countryCode}` },
          { name: productCategory.name, path: `/${params.countryCode}/categories/${params.category.join("/")}` },
        ])}
      />
      <CategoryTemplate
        category={productCategory}
        countryCode={params.countryCode}
      />
    </>
  )
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
