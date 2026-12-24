import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { findPreference, findSuppression, lifecycleService } from "./preferences"
import { normaliseEmail } from "./marketing-rules"
import type { ResolverContainer } from "./send"

/** Read only: absence of a preference is not consent. Never returns an address or creates a row. */
export async function loadCustomerEmailStatus(container: ResolverContainer, customerId: string) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph(input: Record<string, unknown>): Promise<{ data: Array<{ id: string; email?: string | null }> }>
  }
  const { data } = await query.graph({ entity: "customer", fields: ["id", "email"], filters: { id: customerId }, pagination: { take: 1 } })
  if (!data[0]) return null
  const email = normaliseEmail(data[0].email ?? "")
  const svc = lifecycleService(container)
  const [preference, suppression] = email ? await Promise.all([findPreference(svc, email), findSuppression(svc, email)]) : [null, null]
  return { customer_id: data[0].id, marketing: preference?.marketing ?? "none", suppressed: Boolean(suppression) }
}
