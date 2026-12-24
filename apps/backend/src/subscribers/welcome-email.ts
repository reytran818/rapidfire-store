import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handleCustomerCreated } from "../lib/email/welcome"

// Welcome email for a new storefront registration (customer.created carries [{ id }] or { id }).
// Imported customers are skipped (they get the claim email); see lib/email/welcome.ts.
export default async function welcomeEmail({
  event: { data },
  container,
}: SubscriberArgs<{ id: string } | Array<{ id: string }>>) {
  for (const entry of Array.isArray(data) ? data : [data]) {
    if (entry?.id) {
      await handleCustomerCreated(container, entry.id)
    }
  }
}

export const config: SubscriberConfig = {
  event: "customer.created",
  context: { subscriberId: "email-welcome" },
}
