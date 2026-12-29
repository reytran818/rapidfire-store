import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listRuns, makeUnits } from "../../../../lib/costing/make-units"
import { MakeUnitsBody } from "../../../../lib/costing/validators"
import { actorId, parseOrThrow } from "../../inventory-ops/helpers"

// POST /admin/costs/make-units { request_id?, pool_inventory_item_id, bulk_inventory_item_id, quantity, bulk_grams_per_unit, materials[], labour? }
// Makes finished units (in-house pre-rolls ...) from bulk: removes grams x quantity from the bulk pool and adds the units to
// the pack pool, carrying bulk cost + materials + labour into that pool's average cost. Refused when the bulk lacks the grams.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(MakeUnitsBody, req.body)
  const result = await makeUnits(req.scope, {
    request_id: body.request_id ?? null,
    pool_inventory_item_id: body.pool_inventory_item_id,
    bulk_inventory_item_id: body.bulk_inventory_item_id,
    quantity: body.quantity,
    bulk_grams_per_unit: body.bulk_grams_per_unit,
    materials: body.materials,
    labour_micro: body.labour ?? null,
    note: body.note ?? null,
    actor_id: actorId(req),
  })
  res.status(201).json(result)
}

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ runs: await listRuns(req.scope) })
}
