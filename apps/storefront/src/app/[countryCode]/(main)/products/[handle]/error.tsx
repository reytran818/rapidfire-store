"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

// A product page whose backend read failed through every attempt (lib/util/catalog-read.ts). Nothing is stored.
export default function ProductError({ reset }: { reset: () => void }) {
  return <CatalogReadError what="This product" reset={reset} />
}
