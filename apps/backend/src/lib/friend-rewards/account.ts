import { withDataWriteLock } from "../data-requests/writer-guard"
import { ensureAccount, loyaltyService, type Scope } from "../loyalty/service"
import { bind, configuration, personalCode } from "../../modules/loyalty/lib/friends"
import { publicEvent } from "./rules"

export async function friendsAccount(scope: Scope, customer: string, ticket?: string) {
  const service = loyaltyService(scope)
  const config = await service.friendTransaction(configuration)
  if (!config.active) return null
  return withDataWriteLock(scope, async () => {
    const account = await ensureAccount(scope, customer)
    if (ticket) {
      await service.friendTransaction(db => bind(db, ticket, customer, account.id))
      return null
    }
    const summary = await service.summarize(account.id)
    return service.friendTransaction(async db => {
      const { active, terms } = await configuration(db)
      if (!active) return null
      const code = await personalCode(db, account.id)
      // Refused rows are left out: they would tell the inviter whether one particular person already shops here.
      const rows = await db.execute(`select state, joined_at, ordered_at, release_at, earned_at, (terms->>'sender')::int amount
        from friend_reward where sender_id = ? and state in ('joined','ordered','pending','earned','reversed')
        order by joined_at desc`, [account.id])
      return { code, terms, balance: summary.store_credit_cents, available: summary.available_cents, events: rows.map(publicEvent) }
    })
  })
}
