import type { ILockingModule } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { configuration, firstCheckout, settle, type Database, type Reward } from "../../modules/loyalty/lib/friends"
import { renderPointsReady } from "../../modules/email/templates/points-ready"
import { withDataWriteLock } from "../data-requests/writer-guard"
import { loadEmailRuntimeConfig } from "../email/config"
import { sendMarketingEmail } from "../email/marketing"
import { loadRewardsOrder } from "../loyalty/order-load"
import { loyaltyService, type Scope } from "../loyalty/service"
import { conflict, type Contact } from "./rules"
import { affiliateOwnsOrder, joinedCheck, observeOrder } from "./order"

const NO_CART_GRACE_MS = 10 * 60 * 1000

async function identity(db: Database, account: string): Promise<Contact | null> {
  const [row] = await db.execute(`select c.id, c.email, c.phone from loyalty_account a
    join customer c on c.id = a.customer_id where a.id = ? and c.has_account
    and c.deleted_at is null and a.deleted_at is null`, [account])
  if (!row) return null
  // Include prior deliveries even when a saved address has since been removed.
  const addresses = await db.execute(`select phone, address_1, postal_code from customer_address where customer_id = ?
    union all select d.phone, d.address_1, d.postal_code from "order" o
    join order_address d on o.shipping_address_id = d.id where o.customer_id = ?`, [row.id, row.id])
  return { id: row.id, email: row.email, phone: row.phone, addresses }
}

export async function observe(scope: Scope, db: Database, row: Reward, lockedCart?: string) {
  const earned = row.state === "earned"
  // A checkout that failed after linking may have lost its order to compensation.
  // Clear only unreleased progress, never move an existing ledger pair to another order.
  if (!earned && row.order_id) {
    const [reset] = await db.execute(`update friend_reward set order_id = null, ordered_at = null,
      release_at = null, state = 'joined' where id = ? and not exists
      (select 1 from "order" where id = ? and deleted_at is null) returning id`, [row.id, row.order_id])
    if (reset) row.order_id = null
  }
  const first = await firstCheckout(db, row.id)
  // A first order with no cart link that is not a draft (the query leaves drafts out) can never be a checkout:
  // close the claim for good. A young one may only be waiting for its link to be written, so it waits.
  if (first && !first.cart_id) {
    if (Date.now() - new Date(first.created_at).getTime() < NO_CART_GRACE_MS) return null
    return { orderId: first.id, eligible: false, affiliate: false, conflict: null, canceled: false, paidAt: null, remaining: 0 }
  }
  if (!first?.cart_id || first.cart_id !== lockedCart || !first.completed_at) return null
  // A prior guest purchase consumes the opportunity, even unpaid or cancelled.
  // Do not read that guest's financial details or attach their order to this claim.
  const erased = earned && !first.is_registered
  if (!erased && (first.placed_by !== first.buyer || first.legacy_user_id)) {
    return { orderId: first.id, eligible: false, affiliate: false, conflict: null, canceled: false, paidAt: null, remaining: 0 }
  }
  const order = await loadRewardsOrder(scope, first.id)
  if (!order || order.cart?.id !== lockedCart || !order.cart?.completed_at) return null
  // A linked cart alone is provisional. Authorization creates a payment even on
  // unpaid manual rails. Cancellation still counts as the first order.
  const authorized = order.payment_collections?.some(pc => pc?.payments?.some(p => p && "id" in p && p.id))
  if (order.status !== "canceled" && !authorized) return null
  const facts = observeOrder(order, first.buyer, false, null)
  // Erasure detaches both identities. Preserve the booked proof of ownership.
  if (erased) { facts.eligible = true; facts.unread = false }
  joinedCheck(facts, row.joined_at)
  if (!earned) {
    const sender = await identity(db, row.sender_id)
    const friend = await identity(db, row.friend_id)
    facts.conflict = sender && friend ? conflict(sender, friend) : "account_removed"
    facts.affiliate = await affiliateOwnsOrder(scope, order)
  }
  return facts
}

// Mail has its own consent and erasure boundary. Never wait on a provider under the writer lock.
async function notifySender(scope: Scope, reward: Reward) {
  const service = loyaltyService(scope)
  const sender = await service.friendTransaction(async db => {
    const config = await configuration(db)
    if (!config.active || reward.joined_at < config.epoch) return
    const [row] = await db.execute(`select c.id,c.email from friend_reward r
      join loyalty_account a on r.sender_id = a.id join customer c on c.id = a.customer_id
      where r.id = ? and r.state = 'earned' and not r.notified and c.has_account and c.deleted_at is null`, [reward.id])
    return row
  })
  if (!sender?.email) return
  const config = loadEmailRuntimeConfig()
  const result = await sendMarketingEmail(scope, {
    to: sender.email, customerId: sender.id, hasAccount: true, kind: "marketing",
    template: "points-ready", trigger: "points-ready", idempotencyKey: "points-ready:" + reward.id,
    reason: "You signed up for Rapid Fire news and offers.",
    render: footer => renderPointsReady(config, footer),
  }, config)
  if (result.status !== "failed") {
    await service.friendTransaction(db => db.execute("update friend_reward set notified = true where id = ?", [reward.id]))
  }
}

export async function reconcileFriend(scope: Scope, id: string) {
  const service = loyaltyService(scope)
  const cart = (await service.friendTransaction(db => firstCheckout(db, id)))?.cart_id
  const reconcile = () => withDataWriteLock(scope, () => service.friendTransaction((db, adjust) =>
    settle(db, adjust, id, row => observe(scope, db, row, cart))))
  // Same key and acquisition order as completeCartWorkflow. Never wait for
  // checkout while holding the data writer lock or a loyalty transaction.
  const item = cart
    ? await scope.resolve<ILockingModule>(Modules.LOCKING).execute(cart, reconcile, { timeout: 10, expire: 60 })
    : await reconcile()
  if (item) await notifySender(scope, item)
}

export async function reconcileFriendOrder(scope: Scope, orderId: string) {
  const rows = await loyaltyService(scope).friendTransaction(db => db.execute(`select r.id from friend_reward r
    join loyalty_account a on a.id = r.friend_id join "order" o on o.id = ?
    where r.order_id = o.id or (r.order_id is null and a.customer_id = o.customer_id)`, [orderId]))
  for (const row of rows) await reconcileFriend(scope, row.id)
}

export async function healFriends(scope: Scope) {
  const service = loyaltyService(scope)
  await service.friendTransaction(db => db.execute("delete from friend_visit where expires_at <= now()"))
  let after = "00000000-0000-0000-0000-000000000000"
  let failed = 0
  for (;;) {
    const page = await service.friendTransaction(db => db.execute(`select id from friend_reward
      where id > ? and state in ('joined','ordered','pending','earned') order by id limit 100`, [after]))
    for (const row of page) {
      try {
        await reconcileFriend(scope, row.id)
      } catch {
        failed++
      }
      after = row.id
    }
    if (page.length < 100) break
  }
  if (failed) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `Could not reconcile ${failed} friend rewards`)
}
