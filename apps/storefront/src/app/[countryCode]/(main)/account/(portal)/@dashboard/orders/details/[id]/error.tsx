"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

export default function OrderDetailError({ error }: { error: Error }) {
  return <CatalogReadError what="This order" error={error} />
}
