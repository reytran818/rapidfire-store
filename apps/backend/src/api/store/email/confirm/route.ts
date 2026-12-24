import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseBody } from "../../../../lib/email/http"
import { maskEmail } from "../../../../lib/email/marketing-rules"
import { confirmMarketing } from "../../../../lib/email/preferences"

const Body = z.object({ token: z.string().max(600) }).strict()

/**
 * POST /store/email/confirm { token }: step 2 of the marketing double opt-in (the link in the confirmation
 * email). The page asks for a button press first, so a link scanner opening the link cannot confirm for the
 * person. The token must be the one for the latest request (see confirmMarketing).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = parseBody(Body, req.body)
  res.setHeader("Cache-Control", "private, no-store")
  const out = await confirmMarketing(req.scope, body.token)
  if (!out.ok) {
    // `message` is what the storefront's SDK client surfaces as the error text; keep it equal to the reason.
    res.status(out.reason === "unknown" ? 404 : 400).json({ ok: false, reason: out.reason, message: out.reason })
    return
  }
  res.json({ ok: true, email: maskEmail(out.email) })
}
