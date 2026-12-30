import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { loadEmailRuntimeConfig } from "../../../../lib/email/config"
import { renderEmailPreview } from "../../../../lib/shop-settings/email-preview"

// POST /admin/shop-settings/email-preview {template, copy?: {subject?, intro?}}: a read-only render with fictional data.
// A POST so unsaved wording travels in the body; it writes nothing and is not logged (SKIP_AUDIT in lib/staff/gate.ts).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as { template?: unknown; copy?: unknown }
  if (typeof body.template !== "string") throw new MedusaError(MedusaError.Types.INVALID_DATA, "template is required")
  const result = renderEmailPreview(body.template, body.copy, loadEmailRuntimeConfig().storefrontUrl)
  res.setHeader("Cache-Control", "private, no-store")
  if (!result.ok) throw new MedusaError(MedusaError.Types.INVALID_DATA, result.error)
  res.json({ subject: result.mail.subject, html: result.mail.html, text: result.mail.text })
}
