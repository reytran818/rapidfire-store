import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { dbOf } from "../../../../lib/inventory/settle"
import { CRYPTO_LEDGER_MODULE } from "../../../../modules/crypto-payment/ledger"
import { type CaptureCandidate, isCaptureDue, sessionIdOf } from "../../../../modules/crypto-payment/lib/capture"
import { listCaptureCandidates } from "../../../../modules/crypto-payment/lib/capture-container"
import { loadCryptoConfig } from "../../../../modules/crypto-payment/lib/config"
import { findState, type SessionStateLedger } from "../../../../modules/crypto-payment/lib/state"
import { toAwaitingCaptureView } from "../../../../modules/crypto-payment/lib/staff-view"

const SCAN_PAGE_SIZE = 500
const MAX_SCAN_PAGES = 10

const STATUSES = ["awaiting_capture", "all"] as const

// GET /admin/crypto/payments?status=awaiting_capture|all&limit=
//
// Crypto payments on open orders that are NOT captured yet, oldest first (the list staff match against the wallet).
// `awaiting_capture` (default) = the server verified the transfer on-chain and capture is due or in progress: these orders
// are not paid until the capture lands (the automatic capture takes them within minutes; POST .../:id/capture retries it).
// `all` also lists placed crypto orders whose transfer is not verified yet. Ids, amounts, chain and transaction hash only.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const status = typeof req.query.status === "string" ? req.query.status : "awaiting_capture"
  if (!(STATUSES as readonly string[]).includes(status)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "status must be awaiting_capture or all")
  }
  const raw = Number(req.query.limit)
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 100
  const secret = loadCryptoConfig(process.env).signingSecret
  // Page through the candidates (oldest first) until the page is full, so a pile of unverified rows can never hide a
  // verified payment behind the first 500. The scan is bounded; `truncated` says when rows were left unread.
  const db = dbOf(req.scope)
  const selected: Array<{ candidate: CaptureCandidate; verified: boolean }> = []
  let truncated = false
  for (let page = 0; page < MAX_SCAN_PAGES && selected.length < limit; page++) {
    const candidates = await listCaptureCandidates(db, { orderId: null, createdAfter: null, limit: SCAN_PAGE_SIZE, offset: page * SCAN_PAGE_SIZE })
    for (const candidate of candidates) {
      const verified = isCaptureDue(candidate, secret)
      if (status === "all" || verified) selected.push({ candidate, verified })
    }
    if (candidates.length < SCAN_PAGE_SIZE) break
    // A full candidate page does not prove exhaustion, even if it fills the requested result exactly.
    if (selected.length >= limit || page === MAX_SCAN_PAGES - 1) truncated = true
  }
  if (selected.length > limit) {
    selected.length = limit
    truncated = true
  }

  const orderIds = [...new Set(selected.map((s) => s.candidate.order_id).filter((id): id is string => !!id))]
  const display = new Map<string, number | null>()
  if (orderIds.length) {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({ entity: "order", fields: ["id", "display_id"], filters: { id: orderIds } })
    for (const order of data as Array<{ id: string; display_id?: number | null }>) {
      display.set(order.id, order.display_id ?? null)
    }
  }
  const ledger = req.scope.resolve(CRYPTO_LEDGER_MODULE) as unknown as SessionStateLedger
  const now = new Date()
  const payments = await Promise.all(
    selected.map(async ({ candidate, verified }) => {
      const sessionId = sessionIdOf(candidate)
      const row = sessionId ? await findState(ledger, sessionId).catch(() => null) : null
      return toAwaitingCaptureView(
        candidate,
        verified,
        { display_id: candidate.order_id ? display.get(candidate.order_id) : null, chain: row?.chain, tx_hash: row?.tx_hash },
        now
      )
    })
  )
  res.json({ status, payments, count: payments.length, truncated })
}
