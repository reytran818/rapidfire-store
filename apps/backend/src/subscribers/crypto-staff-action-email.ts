import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { guarded } from "../lib/email/send"
import { notifyStaffAction, STAFF_ACTION_EVENT, type StaffActionEventData } from "../lib/email/staff-alerts"

// Staff alert for "PAID CRYPTO ORDER NEEDS STAFF ACTION", orphaned and expired crypto payments.
// The crypto re-check job (src/jobs/recheck-crypto-payments.ts) emits
// `crypto-payment.staff-action-required` with { kind, payment_session_id, cart_id, order_id, reason }
// once per crypto_session_state row that is flagged, orphaned or expired (alerted_at on the row).
export default async function cryptoStaffActionEmail({
  event: { data },
  container,
}: SubscriberArgs<StaffActionEventData>) {
  await guarded(container, STAFF_ACTION_EVENT, async () => {
    await notifyStaffAction(container, data ?? {})
  })
}

export const config: SubscriberConfig = {
  event: STAFF_ACTION_EVENT,
  context: { subscriberId: "email-crypto-staff-action" },
}
