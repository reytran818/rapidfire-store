import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { DEFAULT_COMPLIANCE_FOOTER, loadEmailRuntimeConfig } from "../../../../lib/email/config"
import { marketingSendBlockers } from "../../../../lib/email/marketing-rules"
import { lifecycleService } from "../../../../lib/email/preferences"
import { publicSettings, validateSettingsPatch } from "../../../../lib/lifecycle/settings"

// Lifecycle email settings: abandoned-cart reminders (OFF by default), welcome email and its optional code,
// the Cash App payment reminder. Staff-only (admin auth); customers never read these.

function readiness() {
  const config = loadEmailRuntimeConfig()
  return {
    provider: config.provider,
    // Real mail needs a provider. "local" only writes to the server log; "none" sends nothing.
    sends_real_email: config.provider === "resend" || config.provider === "sendgrid",
    postal_address_set: Boolean(config.postalAddress),
    compliance_footer_set: config.complianceFooter !== DEFAULT_COMPLIANCE_FOOTER,
    // Marketing mail (reminders, offers) is blocked in production until the postal address is set AND the compliance
    // footer (licence number, required statements) is no longer the placeholder.
    marketing_blocked: marketingSendBlockers(config).length > 0,
    marketing_blockers: marketingSendBlockers(config),
    dev_allowlist_active: !config.production && (config.provider === "resend" || config.provider === "sendgrid"),
  }
}

// GET /admin/email/settings
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const settings = await lifecycleService(req.scope).getSettings()
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ settings: publicSettings(settings), readiness: readiness() })
}

// POST /admin/email/settings (a partial body)
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const svc = lifecycleService(req.scope)
  const current = await svc.getSettings()
  const checked = validateSettingsPatch(req.body, current)
  if (!checked.ok) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, checked.errors.join("; "))
  }
  const code = checked.patch.welcome_coupon_code
  if (code) {
    // The code must be a real, active promotion; otherwise the welcome email would print a code that does nothing.
    const promotions = req.scope.resolve(Modules.PROMOTION) as {
      listPromotions: (filters: Record<string, unknown>, config?: Record<string, unknown>) => Promise<Array<{ id: string; status?: string }>>
    }
    const [promotion] = await promotions.listPromotions({ code }, { select: ["id", "status"], take: 1 })
    if (!promotion || promotion.status !== "active") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "welcome_coupon_code: no active promotion has this code")
    }
  }
  const settings = await svc.saveSettings(checked.patch)
  req.scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info(`[email] lifecycle settings saved: ${Object.keys(checked.patch).join(", ") || "no changes"}`)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ settings: publicSettings(settings), readiness: readiness() })
}
