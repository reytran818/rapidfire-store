import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { accountsCsv, accountSummaries, assignmentsCsv, type AssignmentRecord } from "../../../../lib/shipping-accounts/views"
import { loadAccounts, loadCurrentRows, loadReassignments } from "../../../../lib/shipping-accounts/service"
import { SHIPPING_ACCOUNT_MODULE } from "../../../../modules/shipping-account"
import type ShippingAccountModuleService from "../../../../modules/shipping-account/service"

// CSV of accounts or of every assignment (history included). No secrets and no match digests.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const kind = req.query.kind === "assignments" ? "assignments" : "accounts"
  const accounts = await loadAccounts(req.scope)
  let csv: string
  if (kind === "accounts") {
    const [rows, reassignments] = await Promise.all([loadCurrentRows(req.scope), loadReassignments(req.scope)])
    csv = accountsCsv(accountSummaries(accounts, rows, reassignments))
  } else {
    const all = await req.scope.resolve<ShippingAccountModuleService>(SHIPPING_ACCOUNT_MODULE).listShippingAssignments({}, { take: null, order: { created_at: "ASC" } })
    csv = assignmentsCsv(all as unknown as AssignmentRecord[], accounts)
  }
  const day = new Date().toISOString().slice(0, 10)
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Cache-Control", "private, no-store")
  res.setHeader("Content-Disposition", `attachment; filename="shipping-${kind}-${day}.csv"`)
  res.send(csv)
}
