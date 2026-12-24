import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { Scope } from "./service"

/** The customer's email, null when the customer has none, undefined when there is no such customer. */
export async function findCustomerEmail(scope: Scope, customerId: string): Promise<string | null | undefined> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{
      data: Array<{ email?: string | null }>
    }>
  }
  const { data } = await query.graph({ entity: "customer", fields: ["id", "email"], filters: { id: customerId } })
  return data[0] ? (data[0].email ?? null) : undefined
}
