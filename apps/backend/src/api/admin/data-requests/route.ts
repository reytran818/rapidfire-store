import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { DataRequestError, requestSettings } from "../../../lib/data-requests/engine"
import { dataRequestAccess } from "../../../lib/data-requests/access"
import { processDataRequestWorkflow, type DataRequestInput } from "../../../workflows/data-requests/process-data-request"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  if (!await dataRequestAccess(req)) return res.status(403).json({ message: "An assigned owner or manager role is required" })
  res.json({ settings: requestSettings() })
}

// POST bodies keep a verified email out of URLs, access logs and browser history. The staff gate supplies
// permission and request auditing. The workflow requires its own persisted audit before any disclosure/write.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  if (!await dataRequestAccess(req)) return res.status(403).json({ message: "An assigned owner or manager role is required" })
  const body = req.body as Partial<DataRequestInput>
  if (!body || !["preview", "export", "delete"].includes(body.action ?? "")) return res.status(400).json({ message: "Choose preview, export or delete" })
  if ((body.customer_id && !/^cus_[A-Za-z0-9]+$/.test(body.customer_id)) || (body.email && (typeof body.email !== "string" || body.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)))) return res.status(400).json({ message: "Use a valid customer id or verified email" })
  if (body.format && !["json", "csv"].includes(body.format)) return res.status(400).json({ message: "Choose JSON or CSV" })
  try {
    const { result } = await processDataRequestWorkflow(req.scope).run({ input: {
      actor_id: req.auth_context.actor_id,
      customer_id: body.customer_id,
      email: body.email,
      action: body.action!,
      format: body.format,
      verification_reference: body.verification_reference,
      preview_token: body.preview_token,
    } })
    if (result.action === "export") {
      res.setHeader("Content-Type", result.format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8")
      res.setHeader("Content-Disposition", `attachment; filename="customer-data.${result.format}"`)
      res.setHeader("X-Content-Type-Options", "nosniff")
      return res.send(result.content)
    }
    return res.json(result)
  } catch (error) {
    // No raw query/provider exception is returned or logged. It can contain an address or a token.
    return res.status(400).json({ message: error instanceof DataRequestError ? error.message : "Data request unavailable; review the staff audit" })
  }
}
