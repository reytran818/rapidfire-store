"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

export default function DealsError({ error }: { error: Error }) {
  return <CatalogReadError what="Deals" error={error} />
}
