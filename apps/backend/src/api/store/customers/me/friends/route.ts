import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { friendsAccount } from "../../../../../lib/friend-rewards/account"

function customer(req: AuthenticatedMedusaRequest) {
  const id = req.auth_context?.actor_id
  if (!id) throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Sign in required")
  return id
}

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ account: await friendsAccount(req.scope, customer(req)) })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const id = customer(req)
  const ticket = (req.body as { ticket?: unknown })?.ticket
  if (typeof ticket === "string" && /^[0-9a-f]{64}$/.test(ticket)) await friendsAccount(req.scope, id, ticket)
  res.json({ ok: true })
}
