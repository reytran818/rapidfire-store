import type { MedusaContainer } from "@medusajs/framework/types"
import { healFriends } from "../lib/friend-rewards/reconcile"

export default async function reconcileFriendRewards(container: MedusaContainer) {
  await healFriends(container)
}

export const config = { name: "reconcile-friend-rewards", schedule: "17 * * * *" }
