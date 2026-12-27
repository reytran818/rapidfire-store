import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { loadCashAppConfig } from "../../../../../../modules/cashapp-payment/lib/config"
import { normalizeReportedName } from "../../../../../../modules/cashapp-payment/lib/decisions"
import { loadCashAppByOrder } from "../../../../../../modules/cashapp-payment/lib/load"
import { toStoreView } from "../../../../../../modules/cashapp-payment/lib/views"
import { reportCashAppPaymentWorkflow } from "../../../../../../modules/cashapp-payment/workflows/report-cashapp-payment"

const ReportBody = z.object({ cashapp_name: z.string().max(200) })

// POST /store/cashapp/orders/:id/report  { cashapp_name }
//
// "I've paid": the customer gives the Cash App name or $cashtag they paid from
// so staff can match the payment faster. This NEVER changes the payment
// status; only staff confirm payments. Limited to a few reports per order.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const parsed = ReportBody.safeParse(req.body)
  const name = parsed.success ? normalizeReportedName(parsed.data.cashapp_name) : undefined
  if (!name) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Enter the Cash App name or $cashtag you paid from (2 to 60 characters).",
      "shopper_refusal"
    )
  }
  await reportCashAppPaymentWorkflow(req.scope).run({
    input: { order_id: req.params.id, reported_name: name },
  })
  const loaded = await loadCashAppByOrder(req.scope, req.params.id)
  res.json({
    reported: true,
    cashapp: loaded ? toStoreView(loaded, loadCashAppConfig(process.env)) : null,
  })
}
