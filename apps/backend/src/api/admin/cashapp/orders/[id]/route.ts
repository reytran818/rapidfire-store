import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadCashAppConfig } from "../../../../../modules/cashapp-payment/lib/config"
import { loadCashAppByOrder, resolveLedger } from "../../../../../modules/cashapp-payment/lib/load"
import { callerCan } from "../../../../../lib/costing/access"
import { redactAdminEmail, toAdminView } from "../../../../../modules/cashapp-payment/lib/views"

// GET /admin/cashapp/orders/:id
//
// The Cash App state of one order for the order-page widget, with the audit
// trail. { cashapp: null } when the order was not paid with Cash App.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const loaded = await loadCashAppByOrder(req.scope, req.params.id)
  if (!loaded) {
    res.json({ cashapp: null })
    return
  }
  const events = loaded.record
    ? await resolveLedger(req.scope).listCashAppPaymentEvents(
        { cashapp_payment_id: loaded.record.id },
        { order: { created_at: "ASC" }, take: 100 }
      )
    : []
  const canSeeEmail = await callerCan(req, "customers.export").catch(() => false)
  res.json({ cashapp: redactAdminEmail(toAdminView(loaded, loadCashAppConfig(process.env), new Date(), events), canSeeEmail) })
}
