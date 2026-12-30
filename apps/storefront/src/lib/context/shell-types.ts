import type { BuyAgain, ForYou } from "@lib/data/recommendations"
import type { StoreCart, StoreCartShippingOption } from "@medusajs/types"

/** Answer of GET /api/shell: the personal state the static catalog shell cannot hold. */
export type ShellPayload = {
  signedIn: boolean
  friendReceipt?: boolean
  cart: StoreCart | null
  shippingOptions: StoreCartShippingOption[]
  /** Units left per variant in the bag; null = not tracked. */
  stock: Record<string, number | null>
  /** True when the bag already belongs to the signed-in customer (false = the transfer banner may apply). */
  customerHasCart: boolean
}

/** Answer of GET /api/shell/rails. */
export type RailsPayload = { buyAgain: BuyAgain; forYou: ForYou | null }
