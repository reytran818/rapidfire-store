import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import type { Scope } from "./service"

/** A code may carry a Medusa promotion code, which must exist. Refuses an unknown one. */
export async function checkPromotionCode(scope: Scope, promotionCode: string): Promise<void> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: unknown[] }>
  }
  const { data } = await query.graph({ entity: "promotion", fields: ["id", "code", "status"], filters: { code: promotionCode } })
  if (!data.length) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `No Medusa promotion has the code ${promotionCode}`)
  }
}
