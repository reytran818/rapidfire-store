import { withDataWriteLock } from "../../../../lib/data-requests/writer-guard"
import { importRowIsErased } from "../../../../lib/data-requests/erasure-state"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { affiliateService } from "../../../../lib/affiliate/service"
import { isValidEmail, normaliseEmail } from "../../../../modules/affiliate/lib/emails"

const Body = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().max(254).refine(isValidEmail, "Enter a valid email"),
    website: z.string().trim().max(300).optional(),
    message: z.string().trim().max(1500).optional(),
    accept_terms: z.literal(true),
    // Honeypot: real people leave it empty.
    company: z.string().max(200).optional(),
  })
  .strict()

// POST /store/affiliates/apply: the public "Become an affiliate" form. Rate limited in middlewares.ts.
// Creates a PENDING affiliate for staff to approve; it earns nothing until then. An email that already has an
// application or account gets the same answer and no second row (no way to probe who is an affiliate).
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const service = affiliateService(req.scope)
  const settings = await service.getSettings()
  res.setHeader("Cache-Control", "private, no-store")
  if (!settings.program_enabled || !settings.accept_applications) {
    res.status(403).json({ type: "not_allowed", message: "Applications are closed right now." })
    return
  }
  if (body.company) {
    res.status(201).json({ received: true })
    return
  }
  await withDataWriteLock(req.scope, async () => {
    // An erased address gets the same answer as an existing application, without keeping new personal data.
    if (await importRowIsErased(req.scope, { email: body.email })) return
    const key = normaliseEmail(body.email)
    const existing = await service.listAffiliates({}, { take: 5000 })
    if (!existing.some((a) => normaliseEmail(a.email) === key)) {
      await service.createAffiliates({
        name: body.name,
        email: body.email,
        status: "pending",
        source: "application",
        terms_accepted_at: new Date(),
        applicant_website: body.website || null,
        applicant_message: body.message || null,
      })
    }
  })
  res.status(201).json({ received: true })
}
