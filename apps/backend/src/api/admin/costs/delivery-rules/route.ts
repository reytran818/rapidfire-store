import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { saveDeliveryRule } from "../../../../lib/costing/mutations"
import { DeliveryRuleBody } from "../../../../lib/costing/validators"
import { rowsOf } from "../../../../lib/inventory/ledger-store"
import { dbOf } from "../../../../lib/inventory/settle"
import { parseOrThrow } from "../../inventory-ops/helpers"

// Delivery COST rules (what getting an order to the customer costs the store, not the fee the customer pays):
// a default, optionally per delivery area and per shipping option. GET also lists the areas and shipping options to pick from.
async function payload(req: AuthenticatedMedusaRequest) {
  const db = dbOf(req.scope)
  const rules = rowsOf(await db.raw(`select id, area, option_id, cost_cents from delivery_cost_rule where deleted_at is null order by area nulls first, option_id nulls first`))
  const options = rowsOf(await db.raw(`select id, name from shipping_option where deleted_at is null order by name`))
  let areas: string[] = []
  try {
    const [setting] = rowsOf(await db.raw(`select data from delivery_setting where scope = 'global' and deleted_at is null limit 1`))
    areas = ((setting?.data?.areas ?? []) as Array<{ name: string }>).map((a) => a.name)
  } catch {
    areas = []
  }
  return { rules: rules.map((r) => ({ ...r, cost_cents: Number(r.cost_cents) })), options, areas }
}

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json(await payload(req))
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(DeliveryRuleBody, req.body)
  await saveDeliveryRule(dbOf(req.scope), { area: body.area?.trim() || null, option_id: body.option_id?.trim() || null, cost_cents: body.cost })
  res.status(201).json(await payload(req))
}
