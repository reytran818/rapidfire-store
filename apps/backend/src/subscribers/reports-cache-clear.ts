import type { SubscriberConfig } from "@medusajs/framework"
import { clearFactsCache } from "../lib/reports/facts"

// A captured or refunded payment must show in the sales report at once on THIS process; the other process
// catches up within the cache time, or at once with ?fresh=1. Nothing is read or written here.
export default async function reportsCacheClear() {
  clearFactsCache()
}

export const config: SubscriberConfig = {
  event: ["payment.captured", "payment.refunded", "order.canceled"],
}
