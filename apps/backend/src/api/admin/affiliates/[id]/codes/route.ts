import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { isUniqueViolation } from "../../../../../lib/affiliate/errors"
import { parseOrThrow } from "../../../../../lib/affiliate/http"
import { checkPromotionCode } from "../../../../../lib/affiliate/promotions"
import { affiliateService } from "../../../../../lib/affiliate/service"
import { cleanCode, codeKey, randomCode } from "../../../../../modules/affiliate/lib/codes"

const Body = z
  .object({
    code: z.string().trim().max(32).optional(),
    promotion_code: z.string().trim().max(100).nullable().optional(),
  })
  .strict()

// POST /admin/affiliates/:id/codes { code?, promotion_code? }: add a referral code (a random one when none is given).
// A promotion_code (an existing Medusa promotion) is the only way a referral can change a price.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const service = affiliateService(req.scope)
  const [affiliate] = await service.listAffiliates({ id: req.params.id }, { take: 1 })
  if (!affiliate) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Affiliate not found")
  }
  const wanted = body.code ? cleanCode(body.code) : randomCode()
  if (!wanted) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A code is 3 to 32 letters, digits, - or _")
  }
  if (body.promotion_code) {
    await checkPromotionCode(req.scope, body.promotion_code)
  }
  try {
    const code = await service.createAffiliateCodes({
      affiliate_id: affiliate.id,
      code: wanted,
      code_key: codeKey(wanted)!,
      active: true,
      promotion_code: body.promotion_code || null,
    })
    res.status(201).json({ code })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "That code is already taken")
    }
    throw error
  }
}
