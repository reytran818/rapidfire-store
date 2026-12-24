import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { resolveCustomerId } from "../../../../lib/recommendations/http"
import { isTrackingEnabled } from "../../../../lib/visitor-tracking/config"
import { dbOf } from "../../../../lib/visitor-tracking/service-access"
import { linkVisitorToCustomer, sqlLinkStore } from "../../../../lib/visitor-tracking/link"

// POST /store/visitor-events/link { visitor_id }
// Links this browser's visitor to the signed-in customer. The customer comes ONLY from the auth token
// (bearer or session); a customer_id in the body is ignored. 401 without a customer token. A visitor
// already linked to another customer stays as it is (409). The storefront calls it from a server action
// (the token lives in an httpOnly cookie, so the browser cannot send it to Medusa itself).
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  if (!isTrackingEnabled()) {
    res.status(204).end()
    return
  }
  const customerId = await resolveCustomerId(req, res)
  const result = await linkVisitorToCustomer(sqlLinkStore(dbOf(req.scope), req.scope), {
    auth: customerId ? { actor_id: customerId, actor_type: "customer" } : null,
    body: req.body,
    now: new Date(),
  })
  switch (result.status) {
    case "unauthenticated":
      res.status(401).json({ type: "unauthorized", message: "Customer authentication required" })
      return
    case "invalid_visitor":
      res.status(400).json({ type: "invalid_data", message: "Invalid visitor" })
      return
    case "conflict":
      res.status(409).json({ type: "conflict", message: "Visitor already linked" })
      return
    default:
      // `kind` (login or signup) lets the storefront send the matching pixel event; nothing personal.
      res.status(200).json({ ok: true, status: result.status, ...(result.status === "linked" ? { kind: result.kind } : {}) })
  }
}
