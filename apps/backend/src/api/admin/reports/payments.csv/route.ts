import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { dbOf } from "../../../../lib/inventory/settle"
import { loadOrderFactsFresh } from "../../../../lib/reports/facts"
import { loadPaymentRows, loadPaymentsCsv, PaymentRangeTooLargeError } from "../../../../lib/reports/payments"
import { paramsFrom, SalesQuerySchema } from "../../../../lib/reports/range"
import { logExport } from "../../exports/helpers"
import { parseOrThrow } from "../../inventory-ops/helpers"

// GET /admin/reports/payments.csv?from=&to=&basis=placed|cash&include_legacy=&exclude_testers=
// One row per captured payment and per refund, for reconciling against Cash App, processor and bank
// statements. No names, emails or addresses. Permission reports.view (the read-only accountant role has it).
// Rows and facts are read fresh (no 60 s cache), and the file is stamped with that read.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(SalesQuerySchema, req.query)
  const params = paramsFrom(q)
  let body: string
  try {
    body = await loadPaymentsCsv(params, {
      loadRows: () => loadPaymentRows(dbOf(req.scope), params),
      loadFacts: () => loadOrderFactsFresh(req.scope),
    })
  } catch (e) {
    if (e instanceof PaymentRangeTooLargeError) throw new MedusaError(MedusaError.Types.INVALID_DATA, e.message)
    throw e
  }
  await logExport(req, "payments", Math.max(0, body.split("\n").filter(Boolean).length - 1), "/admin/reports/payments.csv")
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="payments-${params.basis}-${params.from}-to-${params.to}.csv"`)
  res.setHeader("Cache-Control", "no-store")
  res.send(body)
}
