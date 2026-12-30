import type { MedusaContainer } from "@medusajs/framework/types"
import { normaliseDashboardBlocks, settingDef } from "./definitions"
import { shopSettingsService } from "./admin"
import { validateValue } from "./definitions"
import { orderMinimumDollars } from "../pricing-rules/order-minimum"
import { loyaltyService } from "../loyalty/service"

/** The only keys the public route copies. Each is plain text or a number/list of known ids (checked on save). */
const PUBLIC_KEYS = [
  "business.contact_phone", "business.contact_sms", "business.contact_email", "business.contact_telegram",
  "business.contact_whatsapp", "business.contact_signal", "business.contact_hours",
  "orders.new_product_days", "dashboard.blocks", "dashboard.hidden",
] as const

export async function publicShopInfo(scope: Pick<MedusaContainer, "resolve">) {
  const rows = new Map((await shopSettingsService(scope).readAll()).map((r) => [r.key, r.value]))
  const out: Record<string, unknown> = {}
  for (const key of PUBLIC_KEYS) {
    const def = settingDef(key)!
    const own = rows.get(key)
    // Only a stored, valid value is sent. The shop keeps using its own server value for everything else.
    if (own !== undefined && validateValue(def, own).ok) out[key] = own
  }
  if (Array.isArray(out["dashboard.blocks"])) out["dashboard.blocks"] = normaliseDashboardBlocks(out["dashboard.blocks"] as string[])
  // The shop turns order + hidden into the final list itself (its own default blocks may be newer than this server's).
  if (Array.isArray(out["dashboard.hidden"])) out["dashboard.hidden"] = (out["dashboard.hidden"] as string[]).filter((id) => id !== "current")
  // The minimum order the server ENFORCES (stored, else this server's own variable): the cart shows exactly this number.
  // Sent when staff stored one (0 included: it switches an older shop variable off) or the server has a variable of its own.
  const minimum = orderMinimumDollars()
  if (rows.has("orders.minimum_order") || minimum > 0) out["orders.minimum_order"] = minimum
  // Rewards on or off (the Rewards page): the Help page shows its rewards answer only while the programme is on.
  try {
    out["rewards.on"] = Boolean((await loyaltyService(scope).getSettings())?.program_enabled)
  } catch {
    // Unknown: the Help page then shows no rewards answer, exactly as when the programme is off.
  }
  return { settings: out }
}
