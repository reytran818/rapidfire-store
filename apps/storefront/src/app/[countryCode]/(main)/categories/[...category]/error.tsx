"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

// A category page whose backend read failed. Nothing is stored; the next visit renders again.
export default function CategoryError({ reset }: { reset: () => void }) {
  return <CatalogReadError what="This category" reset={reset} />
}
