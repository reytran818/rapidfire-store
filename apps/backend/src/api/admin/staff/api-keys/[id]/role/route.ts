import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../../../lib/staff/gate"
import { parseOrThrow, userIdOf } from "../../../../../../lib/staff/http"
import { ROLES } from "../../../../../../lib/staff/roles"
import { staffService } from "../../../../../../lib/staff/service"

const Body = z.object({ role: z.enum(ROLES).nullable() }).strict()

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = userIdOf(req)
  if (!actor) throw new MedusaError(MedusaError.Types.FORBIDDEN, "Sign in as an owner to assign API key roles")
  const { role } = parseOrThrow(Body, req.body)
  const change = await staffService(req.scope).setApiKeyStaffRole(req.params.id, role, actor)
  if (change.entryId) annotateAudit(res, { committedEntryId: change.entryId })
  res.json({ api_key_id: req.params.id, role, changed: change.changed })
}
