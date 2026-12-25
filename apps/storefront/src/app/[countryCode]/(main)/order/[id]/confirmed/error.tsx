"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

export default function OrderConfirmedError({ reset }: { reset: () => void }) {
  return <CatalogReadError what="Your order is placed, but this page" reset={reset} />
}
