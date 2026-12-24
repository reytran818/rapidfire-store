import { Metadata } from "next"

import AccountNav from "@modules/account/components/account-nav"
import { getAccountAffiliate } from "@modules/account/templates/account-layout"
import Overview from "@modules/account/components/overview"
import { retrieveCustomer } from "@lib/data/customer"
import { retrieveLoyalty } from "@lib/data/loyalty"
import { listOrders } from "@lib/data/orders"

export const metadata: Metadata = {
  title: "Account",
  description: "Overview of your account activity.",
  robots: { index: false, follow: false },
}

export default async function OverviewTemplate() {
  const customer = await retrieveCustomer().catch(() => null)
  if (!customer) return null
  const orders = (await listOrders().catch(() => null)) || null
  const loyalty = await retrieveLoyalty()


  const isAffiliate = await getAccountAffiliate()
  return (
    <Overview
      customer={customer}
      orders={orders}
      loyalty={loyalty}
      navigation={<AccountNav isAffiliate={isAffiliate} />}
    />
  )
}
