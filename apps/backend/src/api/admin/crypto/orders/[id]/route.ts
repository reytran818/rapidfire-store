import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { CRYPTO_PAYMENT_PROVIDER_ID } from "../../../../../lib/payment-providers"
import { CRYPTO_LEDGER_MODULE } from "../../../../../modules/crypto-payment/ledger"
import { findState, type SessionStateLedger } from "../../../../../modules/crypto-payment/lib/state"
import { type OrderCryptoPayment, toOrderCryptoView } from "../../../../../modules/crypto-payment/lib/staff-view"

type OrderRow = {
  id: string
  status?: string | null
  payment_collections?: Array<{ payments?: Array<OrderCryptoPayment | null> | null } | null> | null
}

// GET /admin/crypto/orders/:id
//
// The crypto payment of one order for the order-page widget: payment status
// and, when staff must act (the payment was canceled while the order is open,
// or the re-check job flagged it), the reason. { crypto: null } when the order
// was not paid with crypto. Admin auth (every /admin route).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "status",
      "payment_collections.payments.id",
      "payment_collections.payments.provider_id",
      "payment_collections.payments.payment_session_id",
      "payment_collections.payments.canceled_at",
      "payment_collections.payments.captured_at",
    ],
    filters: { id: req.params.id },
  })
  const order = (data as OrderRow[])[0]
  const payments = (order?.payment_collections ?? [])
    .flatMap((c) => c?.payments ?? [])
    .filter((p): p is OrderCryptoPayment => p?.provider_id === CRYPTO_PAYMENT_PROVIDER_ID)
  // The newest crypto payment that is not canceled wins; otherwise the last one.
  const payment = [...payments].reverse().find((p) => !p.canceled_at) ?? payments[payments.length - 1]
  if (!order || !payment) {
    res.json({ crypto: null })
    return
  }
  const ledger = req.scope.resolve(CRYPTO_LEDGER_MODULE) as unknown as SessionStateLedger
  const row = payment.payment_session_id ? await findState(ledger, payment.payment_session_id) : null
  res.json({ crypto: toOrderCryptoView(order, payment, row) })
}
