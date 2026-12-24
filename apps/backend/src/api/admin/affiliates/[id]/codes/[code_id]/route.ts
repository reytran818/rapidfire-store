import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../../lib/affiliate/http"
import { checkPromotionCode } from "../../../../../../lib/affiliate/promotions"
import { affiliateService } from "../../../../../../lib/affiliate/service"

const Body = z
  .object({
    active: z.boolean().optional(),
    promotion_code: z.string().trim().max(100).nullable().optional(),
  })
  .strict()

// PATCH /admin/affiliates/:id/codes/:code_id { active?, promotion_code? }
// The code text never changes (links already shared must keep working); turn it off instead.
export async function PATCH(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const service = affiliateService(req.scope)
  const [code] = await service.listAffiliateCodes({ id: req.params.code_id, affiliate_id: req.params.id }, { take: 1 })
  if (!code) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Code not found")
  }
  if (body.promotion_code) {
    await checkPromotionCode(req.scope, body.promotion_code)
  }
  const updated = await service.updateAffiliateCodes({
    id: code.id,
    ...(body.active !== undefined ? { active: body.active } : {}),
    ...(body.promotion_code !== undefined ? { promotion_code: body.promotion_code || null } : {}),
  })
  res.json({ code: updated })
}
