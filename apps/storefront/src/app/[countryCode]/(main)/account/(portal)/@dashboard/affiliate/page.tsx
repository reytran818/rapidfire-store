import { Metadata } from "next"
import { retrieveCustomer } from "@lib/data/customer"
import { notFound } from "next/navigation"

import { retrieveAffiliate } from "@lib/data/affiliate"
import AffiliateDashboardView from "@modules/affiliate/dashboard"

export const metadata: Metadata = {
  title: "Affiliate dashboard",
  description: "Your referral link, visits, referred orders and payouts.",
  robots: { index: false, follow: false },
}

export default async function AffiliatePage() {
  if (!await retrieveCustomer()) return null
  const data = await retrieveAffiliate()
  if (!data) {
    notFound()
  }
  return <AffiliateDashboardView data={data} />
}
