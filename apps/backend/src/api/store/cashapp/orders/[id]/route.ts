import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { loadCashAppConfig } from "../../../../../modules/cashapp-payment/lib/config"
import { loadCashAppByOrder } from "../../../../../modules/cashapp-payment/lib/load"
import { toStoreView } from "../../../../../modules/cashapp-payment/lib/views"

// GET /store/cashapp/orders/:id
//
// Cash App instructions for a placed order: $cashtag, exact amount, the
// reference to type in the Cash App note, a cash.app link, the pay-by time and
// the status (awaiting_payment | paid | canceled). The order id works as the
// bearer secret, exactly like GET /store/orders/:id. No staff data is returned.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const loaded = await loadCashAppByOrder(req.scope, req.params.id)
  if (!loaded) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "No Cash App payment found for this order")
  }
  res.json({ cashapp: toStoreView(loaded, loadCashAppConfig(process.env)) })
}
