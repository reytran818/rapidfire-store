import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listMaterials } from "../../../../../lib/costing/admin"
import { removeMaterial, updateMaterial } from "../../../../../lib/costing/mutations"
import { MaterialPatch } from "../../../../../lib/costing/validators"
import { dbOf } from "../../../../../lib/inventory/settle"
import { parseOrThrow } from "../../../inventory-ops/helpers"

// PATCH /admin/costs/materials/:id   DELETE /admin/costs/materials/:id (soft: sizes using it become "cost incomplete")
export async function PATCH(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(MaterialPatch, req.body)
  const db = dbOf(req.scope)
  await updateMaterial(db, req.params.id, { name: body.name, active: body.active, cost_micro: body.cost })
  res.json({ materials: await listMaterials(db) })
}

export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const db = dbOf(req.scope)
  await removeMaterial(db, req.params.id)
  res.json({ materials: await listMaterials(db) })
}
