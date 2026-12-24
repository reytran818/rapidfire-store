import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { createStaffAccountFromIdentity } from "../../../../lib/staff/account-creation"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const user = await createStaffAccountFromIdentity(req.scope, req.auth_context, "cloud")
  res.status(200).json({ user })
}
