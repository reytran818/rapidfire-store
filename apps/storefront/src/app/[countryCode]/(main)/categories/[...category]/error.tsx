"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

// A category page whose backend read failed. Nothing is stored; the next visit renders again.
export default function CategoryError({ error }: { error: Error }) {
  return <CatalogReadError what="This category" error={error} />
}
