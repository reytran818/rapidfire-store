import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { loadEmailRuntimeConfig } from "../../../lib/email/config"
import { parseBody } from "../../../lib/email/http"
import { normaliseEmail } from "../../../lib/email/marketing-rules"
import { publicOutcome, requestStockAlert } from "../../../lib/stock-alerts/service"

// POST /store/stock-alerts { variant_id, email? }: "Email me when it's back" for a sold-out size.
// A signed-in customer is identified from the auth token and watched at once (their account email is used, never a
// body email). A guest gives an address and confirms it by link first. Public, rate limited in rate-limits.ts.

const Body = z
  .object({
    variant_id: z.string().min(1).max(80),
    email: z.string().max(254).optional(),
  })
  .strict()

const OUTCOME_STATUS: Record<string, number> = {
  throttled: 429,
  unavailable: 404,
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseBody(Body, req.body)
  res.setHeader("Cache-Control", "private, no-store")

  let customerId: string | null = null
  let email = normaliseEmail(body.email ?? "")
  const actor = req.auth_context?.actor_id
  if (actor) {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "customer",
      fields: ["id", "email", "has_account"],
      filters: { id: actor },
    })
    const customer = data[0] as { id: string; email?: string | null; has_account?: boolean } | undefined
    if (customer?.has_account) {
      customerId = customer.id
      email = normaliseEmail(customer.email ?? "")
    }
  }
  if (!email) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "email: a valid email address is required")
  }

  const result = await requestStockAlert(req.scope, { variantId: body.variant_id, email, customerId }, loadEmailRuntimeConfig())
  const out = { outcome: publicOutcome(result.outcome, Boolean(customerId)) }
  // `message` is what the storefront's SDK client surfaces when the status is an error; keep it equal to the outcome.
  res.status(OUTCOME_STATUS[out.outcome] ?? 200).json({ outcome: out.outcome, message: out.outcome })
}
