import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../lib/staff/gate"
import { parseOrThrow, userIdOf } from "../../../../lib/staff/http"
import { reassignPerson } from "../../../../lib/shipping-accounts/service"

// Explicit, logged decision: this customer ships on another account from now on (retire flow or mixed clean-up).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(z.object({ person_id: z.string().min(1).max(80), to_account_id: z.string().min(1).max(80), reason: z.string().max(500) }).strict(), req.body)
  const result = await reassignPerson(req.scope, { ...body, actor: userIdOf(req) })
  annotateAudit(res, {
    targetType: "order",
    targetId: body.person_id,
    summary: `customer moved to ${body.to_account_id}`,
    changes: { from: result.reassignment.from_account_id, to: body.to_account_id, reason: body.reason.trim().slice(0, 200) },
  })
  res.json(result)
}
