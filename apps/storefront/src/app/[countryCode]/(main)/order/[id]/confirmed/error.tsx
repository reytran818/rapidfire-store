"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

export default function OrderConfirmedError({ error }: { error: Error }) {
  return <CatalogReadError what="Your order is placed, but this page" error={error} />
}
