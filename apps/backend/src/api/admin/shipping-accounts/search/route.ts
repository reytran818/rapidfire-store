import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/staff/http"
import { searchPeople } from "../../../../lib/shipping-accounts/service"

// Find a customer by customer id, email, phone or order number. A READ sent as POST so the typed email or phone travels
// in the body and never in a URL (HTTP access logs record URLs). The staff gate reads it with `customers.view` and does
// not audit the body. Email and phone are digested with the matching key; nothing is echoed or stored.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const body = parseOrThrow(z.object({ q: z.string().max(200) }).strict(), req.body)
  const q = body.q.trim()
  res.json(q ? await searchPeople(req.scope, q) : { people: [] })
}
