import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ComplianceDateInput } from "../../../lib/compliance/dates"
import { assertDateCapacity, complianceService, listDates, withDateWrite } from "../../../lib/compliance/store"
import { annotateAudit } from "../../../lib/staff/gate"
import { actorId, parseOrThrow } from "../inventory-ops/helpers"

// GET /admin/compliance-dates   filing and licence deadlines, most urgent first (reports.view; staff only data)
// POST /admin/compliance-dates  { kind, title, due_date, notes? }  add one (admin.write)
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json(await listDates(req.scope))
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(ComplianceDateInput, req.body)
  const service = complianceService(req.scope)
  const created = await withDateWrite(req.scope, async () => {
    await assertDateCapacity(service)
    return service.createComplianceDates({ ...body, notes: body.notes || null, created_by: actorId(req) })
  })
  annotateAudit(res, { summary: `Added a ${body.kind} deadline for ${body.due_date}` })
  res.status(201).json({ id: created.id })
}
