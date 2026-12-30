import { notFound } from "next/navigation"
import { retrieveCustomer } from "@lib/data/customer"
import { friendsRead } from "@lib/data/friends-read"
import Refer from "@modules/account/components/refer"

export const metadata = { title: "Refer a friend", robots: { index: false, follow: false } }

export default async function ReferPage() {
  if (!await retrieveCustomer()) return null
  const read = await friendsRead().catch(() => ({ status: "error" as const }))
  if (read.status === "off") notFound()
  if (read.status === "error") {
    return (
      <section className="rf-refer" role="alert" data-testid="refer-unavailable">
        <h1>Refer a friend</h1>
        <p>We could not load this page right now. Please reload to try again.</p>
      </section>
    )
  }
  return <Refer account={read.account} />
}
