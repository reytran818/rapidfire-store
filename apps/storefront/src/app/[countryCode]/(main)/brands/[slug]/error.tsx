"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

// A brand page whose backend read failed. Nothing is stored; the next visit renders again.
export default function BrandError({ error }: { error: Error }) {
  return <CatalogReadError what="This brand" error={error} />
}
