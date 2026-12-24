import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { callerCan } from "../../../../../lib/costing/access"
import { CostInputError } from "../../../../../lib/costing/micro"
import { operatingKind, removeOperating, replaceOperating } from "../../../../../lib/costing/mutations"
import { OperatingBody, operatingAmount } from "../../../../../lib/costing/validators"
import { dbOf } from "../../../../../lib/inventory/settle"
import { parseOrThrow } from "../../../inventory-ops/helpers"

// Entries are listed only to callers with costs.pay_view, so only they may change or remove one: a caller who cannot see
// the list must not be able to blank the other entries to isolate a person's pay.
async function authorize(req: AuthenticatedMedusaRequest) {
  if (!(await callerCan(req, "costs.pay_view"))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Only the owner or the accountant can change or remove a running cost.")
  }
  const kind = await operatingKind(dbOf(req.scope), req.params.id)
  if (!kind) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Running cost not found.")
}

// PUT replaces the entry (the form always sends it whole). DELETE removes it.
export async function PUT(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await authorize(req)
  const body = parseOrThrow(OperatingBody, req.body)
  if (body.kind === "va" && !(await callerCan(req, "costs.pay_view"))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Only the owner can record what a person is paid.")
  }
  let amount: number
  try {
    amount = operatingAmount(body.basis, body.amount)
  } catch (e) {
    if (e instanceof CostInputError) throw new MedusaError(MedusaError.Types.INVALID_DATA, e.message)
    throw e
  }
  await replaceOperating(dbOf(req.scope), req.params.id, {
    kind: body.kind, name: body.name, basis: body.basis, amount,
    hours_per_week: body.hours_per_week ?? null, start_date: body.start_date, end_date: body.end_date ?? null, note: body.note ?? null,
  })
  res.json({ id: req.params.id })
}

export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await authorize(req)
  await removeOperating(dbOf(req.scope), req.params.id)
  res.json({ id: req.params.id, deleted: true })
}
