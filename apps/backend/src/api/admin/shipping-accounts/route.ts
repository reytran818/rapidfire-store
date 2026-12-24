import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { annotateAudit } from "../../../lib/staff/gate"
import { userIdOf } from "../../../lib/staff/http"
import { createAccount, listView } from "../../../lib/shipping-accounts/service"

// Shipping accounts (staff only): the list with order and customer counts, and creating an account.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json(await listView(req.scope))
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const account = await createAccount(req.scope, req.body, userIdOf(req))
  annotateAudit(res, { targetType: "shipping-account", targetId: account.id, summary: `created ${account.title} (${account.carrier})` })
  res.status(201).json({ account })
}
