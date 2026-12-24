import { redirect } from "next/navigation"

// Rapid Fire merchandises by category, strain and brand rather than Medusa
// collections, so a collection URL falls back to the full catalog.
export default async function CollectionPage(props: {
  params: Promise<{ countryCode: string }>
}) {
  const { countryCode } = await props.params
  redirect(`/${countryCode}/store`)
}
