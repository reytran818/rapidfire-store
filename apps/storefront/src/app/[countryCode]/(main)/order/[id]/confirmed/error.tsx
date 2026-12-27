"use client"

import CatalogReadError from "@modules/common/components/catalog-read-error"

export default function OrderConfirmedError({ error }: { error: Error }) {
  return (
    <CatalogReadError what="Order details" error={error}>
      <p>Your order may already be placed. Don’t order again. Try again to view your details.</p>
    </CatalogReadError>
  )
}
