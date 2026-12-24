import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { cashAppCheckoutDeps, reconcileCashAppAdmissions } from "../lib/abuse"
import { runCashAppAutoCancel } from "../lib/auto-cancel"

// Scheduled job body for the Cash App auto-cancel. Medusa only discovers jobs
// in src/jobs, so src/jobs/cancel-unpaid-cashapp-orders.ts re-exports it.
// Staff can also run it on demand: POST /admin/cashapp/auto-cancel.
export default async function cancelUnpaidCashAppOrders(container: MedusaContainer) {
  try {
    await reconcileCashAppAdmissions(cashAppCheckoutDeps(container))
  } catch {
    container.resolve(ContainerRegistrationKeys.LOGGER).warn("[cashapp] checkout admission recovery failed; reservations retained for retry")
  }
  await runCashAppAutoCancel(container)
}

export const config = {
  name: "cancel-unpaid-cashapp-orders",
  schedule: "*/15 * * * *",
}
