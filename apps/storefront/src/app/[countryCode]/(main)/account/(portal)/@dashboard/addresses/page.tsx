import { Metadata } from "next"
import { notFound } from "next/navigation"

import AddressBook from "@modules/account/components/address-book"

import { getRegion } from "@lib/data/regions"
import { retrieveCustomer } from "@lib/data/customer"

export const metadata: Metadata = {
  title: "Addresses",
  description: "View your addresses",
  robots: { index: false, follow: false },
}

export default async function Addresses(props: {
  params: Promise<{ countryCode: string }>
}) {
  const params = await props.params
  const { countryCode } = params
  const customer = await retrieveCustomer()
  if (!customer) return null
  const region = await getRegion(countryCode)

  if (!region) {
    notFound()
  }

  return (
    <div className="w-full" data-testid="addresses-page-wrapper">
      <AddressBook
        customer={customer}
        region={region}
        heading={(
          <header className="min-w-0">
            <h1 className="text-display">Shipping Addresses</h1>
            <p className="text-prose text-fg-muted">
              View and update your shipping addresses, you can add as many as you
              like. Saving your addresses will make them available during checkout.
            </p>
          </header>
        )}
      />
    </div>
  )
}
