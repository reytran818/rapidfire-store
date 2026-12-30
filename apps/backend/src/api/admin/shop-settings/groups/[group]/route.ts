import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { annotateAudit } from "../../../../../lib/staff/gate"
import { SETTING_GROUPS, type SettingGroup } from "../../../../../lib/shop-settings/definitions"
import { buildView, saveGroup } from "../../../../../lib/shop-settings/admin"

// POST /admin/shop-settings/groups/:group {changes: [{key, value, version}], resets: [{key, version}]}
// Only keys of that group are accepted; an unknown key, a wrong value or a stale version saves nothing.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const group = req.params.group as SettingGroup
  if (!(SETTING_GROUPS as readonly string[]).includes(group)) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Unknown settings group")
  }
  const actor = (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id ?? null
  const result = await saveGroup(req.scope, group, req.body, actor)
  res.setHeader("Cache-Control", "private, no-store")
  if (!result.ok) {
    // The caller is told, never silently overwritten (409), or told what to fix (400).
    res.status(result.status).json({ type: result.status === 409 ? "conflict" : "invalid_data", message: result.errors.join(" "), errors: result.errors, conflicts: result.conflicts ?? [] })
    return
  }
  annotateAudit(res, {
    action: "shop_settings.changed",
    targetType: "shop_settings",
    targetId: group,
    summary: result.summary,
    changes: result.changes,
  })
  res.json({ saved: result.saved, view: await buildView(req.scope) })
}
