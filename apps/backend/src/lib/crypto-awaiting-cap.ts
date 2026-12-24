import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { CRYPTO_LEDGER_MODULE } from "../modules/crypto-payment/ledger"
import { RECHECK_WINDOW_MS } from "../modules/crypto-payment/lib/recheck"
import type { SessionStateLedger } from "../modules/crypto-payment/lib/state"
import { clientIpOf, ipDigest } from "./client-ip"
import { getRateLimitStore, logStoreFailure, type RateLimitStore } from "./rate-limit/store"
import { sendTooManyRequests } from "./rate-limit"

// Per-IP cap on open "awaiting" crypto rows (hashes submitted but not mined),
// on top of the per-session (3) and per-cart (5) hash limits. The submit-tx
// route is called from the shopper's browser, so the client IP is known in
// production (nginx sets X-Real-IP); when it is not (local calls, server-side
// callers), only the per-session and per-cart limits apply.
//
// Which sessions an IP submitted for is shared via Redis for the 3 h
// re-check window; whether each is still "awaiting" is read from the
// crypto_session_state ledger, so rows that confirmed, expired or closed stop
// counting at once.

export const MAX_OPEN_AWAITING_PER_IP = 5

export const TOO_MANY_AWAITING_MESSAGE =
  "Too many crypto payments from this connection are still waiting to be confirmed. " +
  "Please wait for them to confirm, or contact support with your transaction hash."

export class AwaitingByIp {
  constructor(private readonly windowMs = RECHECK_WINDOW_MS, private readonly store: RateLimitStore = getRateLimitStore()) {}

  async sessionsFor(ipKey: string, now = Date.now()): Promise<string[]> {
    try {
      return await this.store.members(`rl:crypto-awaiting:${ipKey}`, this.windowMs, now)
    } catch {
      logStoreFailure("crypto-awaiting", "open")
      return []
    }
  }

  async record(ipKey: string, sessionId: string, now = Date.now()): Promise<void> {
    try {
      await this.store.record(`rl:crypto-awaiting:${ipKey}`, sessionId, this.windowMs, now)
    } catch {
      logStoreFailure("crypto-awaiting", "open")
    }
  }
}

/** True when this IP may submit for `sessionId`. Resubmitting for a session already counted is always allowed. */
export async function mayOpenAwaiting(args: {
  tracker: AwaitingByIp
  ipKey: string
  sessionId: string
  ledger: Pick<SessionStateLedger, "listCryptoSessionStates">
  max?: number
  now?: number
}): Promise<boolean> {
  const max = args.max ?? MAX_OPEN_AWAITING_PER_IP
  const others = (await args.tracker.sessionsFor(args.ipKey, args.now)).filter((id) => id !== args.sessionId)
  if (others.length < max) {
    return true
  }
  const rows = await args.ledger.listCryptoSessionStates({ payment_session_id: others, status: ["awaiting"] })
  return rows.length < max
}

const tracker = new AwaitingByIp()

/** Middleware for POST /store/crypto/payment-sessions/:id/submit-tx. */
export async function capAwaitingCryptoPerIp(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  try {
    const ip = clientIpOf(req as never)
    const sessionId = req.params?.id
    if (!ip || !sessionId) {
      return next()
    }
    const ipKey = ipDigest(ip)
    const ledger = req.scope.resolve(CRYPTO_LEDGER_MODULE) as unknown as SessionStateLedger
    if (!(await mayOpenAwaiting({ tracker, ipKey, sessionId, ledger }))) {
      sendTooManyRequests(res, 10 * 60_000, TOO_MANY_AWAITING_MESSAGE)
      return
    }
    await tracker.record(ipKey, sessionId)
    next()
  } catch (error) {
    next(error)
  }
}
