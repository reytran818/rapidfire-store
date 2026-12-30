import { friendsRead } from "@lib/data/friends-read"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { offerLine } from "../refer/copy"
import { Flight } from "../refer/details"

// Nothing while referrals or rewards are off or the read failed: the menu link uses the same answer,
// and a failing read never breaks the rest of the dashboard.
export async function ReferCard() {
  const read = await friendsRead().catch(() => null)
  if (read?.status !== "ok") return null
  const { account } = read
  return (
    <LocalizedClientLink href="/account/refer" className="rf-refer rf-refer-card rf-invite-panel" data-testid="refer-card">
      <div>
        <span className="rf-invite-kicker">Refer a friend · 21+</span>
        <h2>{offerLine(account.terms)}</h2>
        <p>Share your link. Store credit lands after their first paid order.</p>
      </div>
      <Flight />
    </LocalizedClientLink>
  )
}

export default ReferCard
