"use client"

import "@modules/checkout/components/octopay-theme"
import { OctoPayReturn } from "@octopay/medusa-storefront/react"
import { useParams, useRouter } from "next/navigation"

// The OctoSwitch hosted page sends the buyer back here:
//   <storefront origin>/us/octopay/return?purchase_id=...&outcome=...
// The backend's storefront.returnPath must be "/us/octopay/return" (a bare
// "/octopay/return" also works: the middleware redirects it to the region
// prefix and keeps the query string).
export default function OctoPayReturnPage() {
  const { countryCode } = useParams()
  const router = useRouter()

  return (
    <div className="original-payment-return content-container py-12" data-testid="octopay-return-page" data-clarity-mask="True">
      <OctoPayReturn
        checkoutHref={`/${countryCode}/checkout?step=review`}
        onReady={(orderId) =>
          router.replace(`/${countryCode}/order/${orderId}/confirmed`)
        }
      />
    </div>
  )
}
