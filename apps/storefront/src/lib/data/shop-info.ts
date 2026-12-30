import "server-only"

import { sdk } from "@lib/config"
import { parseContact, type ContactInfo } from "@lib/content/contact"
import { newWindowDaysFromEnv } from "@lib/util/new-products"
import { ORDER_MINIMUM } from "@lib/store-config"
import { defaultDashboardBlocks, type DashboardBlock } from "@modules/account/components/overview/dashboard"

// What staff set in Admin > Shop settings and the shop itself shows or follows: contact channels and hours, the New
// window, the account dashboard's blocks. ONE cached read (tag `shop-settings`, expired by the backend's
// `shop-settings.updated` event, 5 minutes at most). It carries only stored values: a missing key, a failed read or an
// old backend means the shop keeps using its own server settings, exactly as before this page existed.

export type ShopInfo = Partial<Record<
  | "business.contact_phone" | "business.contact_sms" | "business.contact_email" | "business.contact_telegram"
  | "business.contact_whatsapp" | "business.contact_signal" | "business.contact_hours"
  | "orders.new_product_days" | "orders.minimum_order",
  string | number
>> & { "rewards.on"?: boolean } & { "dashboard.blocks"?: string[]; "dashboard.hidden"?: string[] }

export async function getShopInfo(): Promise<ShopInfo> {
  return sdk.client
    .fetch<{ settings?: ShopInfo }>("/store/shop-info", { method: "GET", next: { revalidate: 300, tags: ["shop-settings"] } })
    .then((r) => (r && typeof r.settings === "object" && r.settings ? r.settings : {}))
    .catch(() => ({}))
}

const CONTACT_ENV: Record<string, string> = {
  "business.contact_phone": "CONTACT_PHONE",
  "business.contact_sms": "CONTACT_SMS",
  "business.contact_email": "CONTACT_EMAIL",
  "business.contact_telegram": "CONTACT_TELEGRAM",
  "business.contact_whatsapp": "CONTACT_WHATSAPP",
  "business.contact_signal": "CONTACT_SIGNAL",
  "business.contact_hours": "CONTACT_HOURS",
}

/** Pure: the server's contact variables with the stored values laid over them. */
export function contactEnv(env: Record<string, string | undefined>, info: ShopInfo): Record<string, string | undefined> {
  const merged = { ...env }
  for (const [key, name] of Object.entries(CONTACT_ENV)) {
    const value = info[key as keyof ShopInfo]
    if (typeof value === "string" && value.trim()) merged[name] = value
  }
  return merged
}

/** Contact channels: the same validation as before (parseContact), now fed by the stored values first. */
export function contactFromInfo(info: ShopInfo): ContactInfo {
  return parseContact(contactEnv(process.env, info))
}
export async function getContact(): Promise<ContactInfo> {
  return contactFromInfo(await getShopInfo())
}

/** The New window in days: stored value, else the server variable, else 30. */
export async function getNewWindowDays(): Promise<number> {
  const info = await getShopInfo()
  const stored = info["orders.new_product_days"]
  return typeof stored === "number" && Number.isInteger(stored) && stored >= 1 && stored <= 365 ? stored : newWindowDaysFromEnv(process.env.NEW_PRODUCT_WINDOW_DAYS)
}

/**
 * The minimum order in dollars: the number the server enforces (stored by staff, else the server's own variable, sent by
 * /store/shop-info), else this shop's own variable. A failed read keeps the shop's own variable, as before.
 */
export function minimumFrom(info: ShopInfo, fallback: number = ORDER_MINIMUM): number {
  const own = info["orders.minimum_order"]
  return typeof own === "number" && Number.isFinite(own) && own >= 0 ? own : fallback
}
export async function getOrderMinimum(): Promise<number> {
  return minimumFrom(await getShopInfo())
}

export type DashboardBlockId = DashboardBlock

/**
 * Pure: the blocks to show and their order. Staff store the order they arranged and the blocks they turned OFF (same rule as
 * the backend's `resolveDashboardBlocks`). A block of the shop's own default list that is in neither list (added after staff
 * saved) shows at its default place. The current order is always first and on. Nothing stored: undefined = the default list.
 */
export function dashboardBlocksFrom(info: ShopInfo, defaults: readonly string[] = defaultDashboardBlocks): DashboardBlockId[] | undefined {
  const order = info["dashboard.blocks"]
  const hidden = info["dashboard.hidden"]
  if (!Array.isArray(order) && !Array.isArray(hidden)) return undefined
  const off = new Set(Array.isArray(hidden) ? hidden : [])
  const placed = new Set(Array.isArray(order) ? order : [])
  const shown: string[] = []
  for (const id of Array.isArray(order) ? order : []) if (id !== "current" && defaults.includes(id) && !off.has(id) && !shown.includes(id)) shown.push(id)
  defaults.forEach((id, index) => {
    if (id === "current" || placed.has(id) || off.has(id)) return
    let at = 0
    for (let before = index - 1; before >= 0; before--) {
      const found = shown.indexOf(defaults[before])
      if (found >= 0) { at = found + 1; break }
    }
    shown.splice(at, 0, id)
  })
  return ["current", ...shown] as DashboardBlockId[]
}
