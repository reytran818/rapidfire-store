import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseBody } from "../../../../lib/email/http"
import { confirmStockAlert } from "../../../../lib/stock-alerts/service"

// POST /store/stock-alerts/confirm { token }: a guest's confirmation link (the storefront page asks for a button press
// first, so a link scanner cannot confirm for the person). Public, rate limited in rate-limits.ts.

const Body = z.object({ token: z.string().max(600) }).strict()

const FAILURE_STATUS: Record<string, number> = {
  invalid: 400,
  expired: 400,
  superseded: 400,
  suppressed: 400,
  unknown: 404,
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = parseBody(Body, req.body)
  res.setHeader("Cache-Control", "private, no-store")
  const out = await confirmStockAlert(req.scope, body.token)
  if (out.outcome === "confirmed" || out.outcome === "already_active") {
    res.json({ ok: true, outcome: out.outcome })
    return
  }
  res.status(FAILURE_STATUS[out.outcome] ?? 400).json({ ok: false, outcome: out.outcome, message: out.outcome })
}
