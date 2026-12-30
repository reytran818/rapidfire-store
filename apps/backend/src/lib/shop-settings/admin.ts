// The container side of Admin > Shop settings: reads, saves, the activity-log summary and the security notice.
import { randomUUID } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SHOP_SETTINGS_MODULE } from "../../modules/shop-settings"
import type ShopSettingsModuleService from "../../modules/shop-settings/service"
import {
  ALERT_KINDS, DASHBOARD_BLOCKS, EMAIL_CATALOG, SETTINGS, SETTING_GROUPS, serverOnlyStatus, settingDef, validateValue,
  type SettingGroup,
} from "./definitions"
import { planSave, type Plan } from "./plan"
import { emitShopSettingsChanged } from "./revalidate"
import { parseEnv, type StoredRow } from "./snapshot"
import { DEFAULT_COMPLIANCE_FOOTER, loadEmailRuntimeConfig } from "../email/config"
import { marketingSendBlockers } from "../email/marketing-rules"
import { lifecycleService } from "../email/preferences"
import { sendAlertListNotice } from "./notice"

type Scope = Pick<MedusaContainer, "resolve">

export const shopSettingsService = (scope: Scope) => scope.resolve(SHOP_SETTINGS_MODULE) as ShopSettingsModuleService

const GROUPS: Record<SettingGroup, { title: string; blurb: string; links: Array<{ label: string; path: string; note: string }> }> = {
  business: { title: "Business details", blurb: "Shown in emails and on the shop's footer, Help and About pages. An empty value is never shown to customers.", links: [] },
  alerts: { title: "Staff alerts", blurb: "Who is told what, and when.", links: [{ label: "Low stock", path: "/low-stock", note: "Alert levels per product" }, { label: "Buying", path: "/buying", note: "Buying brief and forecast settings" }] },
  emails: { title: "Emails", blurb: "Every email the shop sends, with a test send and your own wording.", links: [{ label: "Abandoned carts and email settings", path: "/abandoned-carts", note: "Cart reminders, welcome email, Cash App reminder" }, { label: "Email campaigns", path: "/email-campaigns", note: "Store news and who receives it" }, { label: "Emails sent", path: "/email-log", note: "What was sent and what failed" }] },
  orders: { title: "Order rules", blurb: "Timing and limits that apply to orders and the New label.", links: [{ label: "Deals and fees", path: "/deals-fees", note: "Prices, fees, shipping and first-order rules" }, { label: "Delivery settings", path: "/delivery", note: "Areas, hours and windows" }, { label: "Rewards", path: "/rewards", note: "Store credit and cash back" }, { label: "Friend referrals", path: "/friend-rewards", note: "Refer a friend" }, { label: "Affiliates", path: "/affiliates", note: "Partner links and payouts" }] },
  dashboard: { title: "Customer dashboard", blurb: "The blocks customers see on their account page.", links: [] },
  photos: { title: "Uploaded photos", blurb: "How photos staff upload are stored.", links: [] },
}

const env = () => process.env as Record<string, string | undefined>

/** What applies without a stored row: the server value, else the default (never a secret). */
export function fallbackValue(key: string): unknown {
  const def = settingDef(key)!
  const fromEnv = parseEnv(def, env())
  return fromEnv !== undefined ? fromEnv : def.default
}

const rowMap = (rows: StoredRow[]) => new Map(rows.map((r) => [r.key, r]))

function missingList(effective: (key: string) => unknown): string[] {
  const out: string[] = []
  const config = loadEmailRuntimeConfig()
  if (!effective("business.postal_address")) out.push("Postal address")
  if (config.complianceFooter === DEFAULT_COMPLIANCE_FOOTER) out.push("21+ footer text")
  if (!effective("business.licence_number")) out.push("Licence number")
  if (!effective("business.support_email")) out.push("Support address")
  return out
}

export async function buildView(scope: Scope) {
  const service = shopSettingsService(scope)
  const rows = rowMap(await service.readAll())
  const valueOf = (key: string): { value: unknown; source: "stored" | "server" | "default" } => {
    const row = rows.get(key)
    const def = settingDef(key)!
    if (row && validateValue(def, row.value).ok) return { value: row.value, source: "stored" }
    const fromEnv = parseEnv(def, env())
    return fromEnv !== undefined ? { value: fromEnv, source: "server" } : { value: def.default, source: "default" }
  }
  const lifecycle = await lifecycleService(scope).getSettings().catch(() => null)
  const lifecycleState: Record<string, boolean | null> = {
    "abandoned-cart-1": lifecycle ? lifecycle.abandoned_enabled : null,
    "abandoned-cart-2": lifecycle ? lifecycle.abandoned_enabled : null,
    welcome: lifecycle ? lifecycle.welcome_enabled : null,
    "cashapp-payment-reminder": lifecycle ? lifecycle.cashapp_reminder_enabled : null,
    "reorder-reminder": lifecycle ? lifecycle.reorder_reminders_enabled : null,
    "store-news": lifecycle ? lifecycle.campaigns_enabled : null,
  }
  const config = loadEmailRuntimeConfig()
  const effectiveMissing = missingList((k) => valueOf(k).value)
  const groups = SETTING_GROUPS.map((id) => ({
    id,
    ...GROUPS[id],
    settings: SETTINGS.filter((d) => d.group === id && !d.key.startsWith("emails.copy.")).map((d) => {
      const row = rows.get(d.key)
      const eff = valueOf(d.key)
      return {
        key: d.key, label: d.label, help: d.help, kind: d.kind, limits: d.limits ?? null, multiline: Boolean(d.multiline),
        used_by: d.usedBy, applies_note: d.appliesNote ?? null, default: d.default, value: eff.value, source: eff.source,
        version: row?.version ?? 0, changed_at: row?.changed_at ?? null, changed_by: row?.updated_by ?? null,
        server_value: parseEnv(d, env()) ?? null,
      }
    }),
  }))
  const emails = EMAIL_CATALOG.map((e) => {
    const copyRow = rows.get(`emails.copy.${e.id}`)
    let switchState: boolean | null = null
    if (e.optional?.kind === "own") switchState = Boolean(valueOf(e.optional.key).value)
    else if (e.optional?.kind === "page") switchState = lifecycleState[e.id] ?? null
    return {
      id: e.id, label: e.label, audience: e.audience, when: e.when, editable: e.editable, placeholders: e.placeholders,
      optional: e.optional, switch_on: switchState, switch_key: e.optional?.kind === "own" ? e.optional.key : null,
      switch_version: e.optional?.kind === "own" ? rows.get(e.optional.key)?.version ?? 0 : null,
      copy: copyRow?.value ?? {}, copy_key: e.editable ? `emails.copy.${e.id}` : null, copy_version: copyRow?.version ?? 0,
    }
  })
  return {
    groups,
    emails,
    dashboard_blocks: DASHBOARD_BLOCKS,
    alert_kinds: ALERT_KINDS,
    server: serverOnlyStatus(env()),
    readiness: {
      provider: config.provider,
      sends_real_email: config.provider === "resend" || config.provider === "sendgrid",
      // Plain words: staff set these on this page now, not in the server file.
      marketing_blockers: marketingSendBlockers(config).map((b) =>
        b.startsWith("EMAIL_POSTAL_ADDRESS") ? "the postal address is not set" : b.startsWith("EMAIL_COMPLIANCE_FOOTER") ? "the 21+ footer text is still the placeholder" : b
      ),
      // Marketing mail is held back only in production; elsewhere the blockers are empty, so say what production would need.
      production: config.production,
      marketing_needs: [
        ...(effectiveMissing.includes("Postal address") ? ["the postal address"] : []),
        ...(effectiveMissing.includes("21+ footer text") ? ["the 21+ footer text"] : []),
      ],
      missing: effectiveMissing,
    },
  }
}

export type SaveResult =
  | { ok: true; saved: string[]; summary: string; changes: Record<string, { from: unknown; to: unknown }> }
  | { ok: false; status: 400 | 409 | 500; errors: string[]; conflicts?: string[] }

/** Applies one validated plan. The stored rows are re-read for the plan; every write is also compare-and-set. */
export async function saveGroup(scope: Scope, group: SettingGroup, body: unknown, actor: string | null): Promise<SaveResult> {
  const service = shopSettingsService(scope)
  const before = rowMap(await service.readAll())
  const plan: Plan = planSave(group, body, before, fallbackValue)
  if (!plan.ok) return plan
  const logger = scope.resolve(ContainerRegistrationKeys.LOGGER) as { info(m: string): void; warn(m: string): void }
  const oldLists = new Map<string, string[]>()
  for (const kind of ALERT_KINDS) oldLists.set(`alerts.${kind}`, ((before.get(`alerts.${kind}`)?.value as string[] | undefined) ?? (fallbackValue(`alerts.${kind}`) as string[])) ?? [])

  const saved: string[] = []
  const changes: Record<string, { from: unknown; to: unknown }> = {}
  for (const step of plan.steps) {
    const out = step.kind === "save"
      ? await service.saveChecked({ key: step.key, value: step.value, previous: step.previous, expectedVersion: step.expectedVersion, actor })
      : await service.resetChecked({ key: step.key, expectedVersion: step.expectedVersion })
    if (!out.ok) {
      return { ok: false, status: 409, errors: ["Someone else changed this just now. Reload to see their change, then make yours again."], conflicts: [step.key, ...saved.map((k) => `${k} (saved)`)] }
    }
    saved.push(step.key)
    changes[step.key] = { from: before.get(step.key)?.value ?? fallbackValue(step.key), to: step.kind === "save" ? step.value : fallbackValue(step.key) }
  }

  const changeId = randomUUID()
  const alertKeys = saved.filter((k) => k.startsWith("alerts.") && oldLists.has(k))
  if (alertKeys.length) {
    const after = rowMap(await service.readAll())
    const listNow = (k: string) => ((after.get(k)?.value as string[] | undefined) ?? (fallbackValue(k) as string[])) ?? []
    for (const key of alertKeys) {
      await sendAlertListNotice(scope, { key, oldList: oldLists.get(key) ?? [], newList: listNow(key), oldSecurity: oldLists.get("alerts.security") ?? [], newSecurity: listNow("alerts.security"), changeId })
    }
  }
  await emitShopSettingsChanged(scope, saved)
  logger.info(`[shop-settings] saved ${saved.join(", ")}`)
  return { ok: true, saved, summary: `Shop settings changed: ${saved.join(", ")}`, changes }
}
