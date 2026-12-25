"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

export default function OrderDetailError({ reset }: { reset: () => void }) {
  return <CatalogReadError what="This order" reset={reset} />
}
