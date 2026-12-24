import { jsonLdString } from "@lib/seo/json-ld"

/** Renders one schema.org JSON-LD block. Server component: no client JS. `<` is escaped by jsonLdString. */
export default function JsonLd({ data }: { data: unknown | null | undefined }) {
  if (!data) return null
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(data) }} />
}
