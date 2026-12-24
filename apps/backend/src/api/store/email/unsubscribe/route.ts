import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseBody } from "../../../../lib/email/http"
import { maskEmail } from "../../../../lib/email/marketing-rules"
import { findSuppression, lifecycleService, unsubscribePreference } from "../../../../lib/email/preferences"
import { resolveTokenSecret, verifyToken } from "../../../../lib/email/tokens"

const Body = z.object({ token: z.string().max(600) }).strict()

const GONE = { valid: false }

/**
 * GET /store/email/unsubscribe?t=TOKEN: what the unsubscribe page shows. Reveals only a masked address and
 * whether the address is already unsubscribed. Changes nothing (link scanners open every link in an email).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const checked = verifyToken(req.query.t, "unsub", resolveTokenSecret())
  if (!checked.ok) {
    res.json(GONE)
    return
  }
  const svc = lifecycleService(req.scope)
  const [pref] = await svc.listEmailPreferences({ id: checked.payload.i }, { take: 1 })
  if (!pref) {
    res.json(GONE)
    return
  }
  const suppressed = Boolean(await findSuppression(svc, pref.email))
  res.json({ valid: true, email: maskEmail(pref.email), unsubscribed: suppressed })
}

/**
 * POST /store/email/unsubscribe { token }: one click, no login. Puts the address on the suppression list, so no
 * marketing, reminder or offer email is sent to it again. Order and account email is unaffected. Idempotent.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = parseBody(Body, req.body)
  res.setHeader("Cache-Control", "private, no-store")
  const checked = verifyToken(body.token, "unsub", resolveTokenSecret())
  if (!checked.ok) {
    res.status(400).json({ ok: false, reason: "invalid" })
    return
  }
  const out = await unsubscribePreference(req.scope, checked.payload.i)
  if (!out.ok) {
    res.status(404).json({ ok: false, reason: "unknown" })
    return
  }
  res.json({ ok: true, email: maskEmail(out.email) })
}
