import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { CRYPTO_LEDGER_MODULE } from "../../../../modules/crypto-payment/ledger"
import { ALERT_STATUSES } from "../../../../modules/crypto-payment/lib/recheck"
import type { SessionStateLedger } from "../../../../modules/crypto-payment/lib/state"
import { toStaffActionView } from "../../../../modules/crypto-payment/lib/staff-view"

// GET /admin/crypto/staff-actions?limit=
//
// Crypto payments that need a person, newest first: flagged (paid but the
// order could not be completed, or the order holds a canceled payment:
// kind "paid_order_canceled_payment"), orphaned and expired rows of the
// crypto_session_state ledger. Admin auth (every /admin route).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const raw = Number(req.query.limit)
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 500) : 100
  const ledger = req.scope.resolve(CRYPTO_LEDGER_MODULE) as unknown as SessionStateLedger
  const rows = await ledger.listCryptoSessionStates(
    { status: ALERT_STATUSES },
    { take: limit, order: { updated_at: "DESC", id: "DESC" } }
  )
  const actions = rows.map(toStaffActionView).filter((view) => view !== null)
  res.json({ actions, count: actions.length })
}
