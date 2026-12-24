import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { annotateAudit } from "../../../../../lib/staff/gate"
import { userIdOf } from "../../../../../lib/staff/http"
import { accountView, updateAccount } from "../../../../../lib/shipping-accounts/service"

// One shipping account: its orders and customers, and edits (title, status, notes...). Retiring returns how many
// customers still ship on it, so staff reassign them explicitly.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json(await accountView(req.scope, req.params.id))
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const result = await updateAccount(req.scope, req.params.id, req.body, userIdOf(req))
  annotateAudit(res, {
    summary: result.before_status !== result.account.status ? `status ${result.before_status} -> ${result.account.status}` : "edited",
    changes: { fields: Object.keys((req.body as Record<string, unknown>) ?? {}) },
  })
  res.json(result)
}
