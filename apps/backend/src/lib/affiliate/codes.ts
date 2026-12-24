import { codeUsable } from "../../modules/affiliate/lib/attribution"
import { codeKey } from "../../modules/affiliate/lib/codes"
import type AffiliateModuleService from "../../modules/affiliate/service"

export type UsableCode = {
  code_id: string
  code: string
  code_key: string
  affiliate_id: string
  promotion_code: string | null
}

/**
 * Looks a typed or linked code up and returns it only when it can earn: the
 * program is on, the code is active, and its affiliate is active. Anything else
 * (unknown, paused, pending, rejected) answers null, and callers show the same
 * neutral message so a code's existence is not revealed.
 */
export async function findUsableCode(service: AffiliateModuleService, raw: unknown): Promise<UsableCode | null> {
  const key = codeKey(raw)
  if (!key) {
    return null
  }
  const [code] = await service.listAffiliateCodes({ code_key: key }, { take: 1 })
  if (!code) {
    return null
  }
  const [affiliate] = await service.listAffiliates({ id: code.affiliate_id }, { take: 1 })
  const settings = await service.getSettings()
  if (
    !codeUsable({
      active: code.active,
      affiliate_status: affiliate?.status ?? "missing",
      program_enabled: settings.program_enabled,
    })
  ) {
    return null
  }
  return {
    code_id: code.id,
    code: code.code,
    code_key: code.code_key,
    affiliate_id: code.affiliate_id,
    promotion_code: code.promotion_code ?? null,
  }
}
