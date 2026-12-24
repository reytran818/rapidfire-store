import type { MedusaContainer } from "@medusajs/framework/types"
import { retryDeliveryNotices } from "../lib/delivery/emails"

export default async function deliveryNotices(container: MedusaContainer) {
  await retryDeliveryNotices(container)
}
export const config = { name: "delivery-notices", schedule: "* * * * *" }
