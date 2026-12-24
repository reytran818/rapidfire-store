import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { ComplianceDateUpdate } from "../../../../lib/compliance/dates"
import { assertDateCapacity, complianceService, withDateWrite } from "../../../../lib/compliance/store"
import { annotateAudit } from "../../../../lib/staff/gate"
import { actorId, parseOrThrow } from "../../inventory-ops/helpers"

// POST /admin/compliance-dates/:id { kind?, title?, due_date?, notes?, done? }  change one, or mark it done / not done.
// Marking done records who and when on the row. Idempotent: the same body twice leaves the same row.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(ComplianceDateUpdate, req.body)
  const service = complianceService(req.scope)
  const id = String(req.params.id ?? "")
  await withDateWrite(req.scope, async () => {
    const [current] = await service.listComplianceDates({ id }, { take: 1 })
    if (!current) throw new MedusaError(MedusaError.Types.NOT_FOUND, "That deadline does not exist.")
    const { done, notes, ...rest } = body
    const patch: Record<string, unknown> = { id, ...rest }
    if (notes !== undefined) patch.notes = notes || null
    if (done !== undefined && done !== current.done) {
      if (!done) await assertDateCapacity(service)
      patch.done = done
      patch.done_at = done ? new Date() : null
      patch.done_by = done ? actorId(req) : null
    }
    if (Object.keys(patch).length > 1) await service.updateComplianceDates(patch as never)
  })
  annotateAudit(res, { summary: body.done === undefined ? "Changed a deadline" : body.done ? "Marked a deadline done" : "Reopened a deadline" })
  res.json({ id })
}
