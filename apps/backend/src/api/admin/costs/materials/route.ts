import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listMaterials } from "../../../../lib/costing/admin"
import { insertMaterial } from "../../../../lib/costing/mutations"
import { MaterialBody } from "../../../../lib/costing/validators"
import { dbOf } from "../../../../lib/inventory/settle"
import { parseOrThrow } from "../../inventory-ops/helpers"

// GET /admin/costs/materials   POST /admin/costs/materials { name, cost?, active? }
// Packaging materials (jar, lid, label, bag, cone, tube, box ...). Changing a price changes FUTURE unit costs only.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ materials: await listMaterials(dbOf(req.scope)) })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(MaterialBody, req.body)
  const db = dbOf(req.scope)
  await insertMaterial(db, { name: body.name, cost_micro: body.cost ?? null, active: body.active ?? true })
  res.status(201).json({ materials: await listMaterials(db) })
}
