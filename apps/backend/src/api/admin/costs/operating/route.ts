import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { callerCan } from "../../../../lib/costing/access"
import { CostInputError, microToCents } from "../../../../lib/costing/micro"
import { insertOperating } from "../../../../lib/costing/mutations"
import { loadOperatingCosts } from "../../../../lib/costing/profit-report"
import { approxMonthlyMicro, costOverRange } from "../../../../lib/costing/running"
import { OperatingBody, operatingAmount } from "../../../../lib/costing/validators"
import { dayKey } from "../../../../lib/forecasting/engine"
import { dbOf } from "../../../../lib/inventory/settle"
import { parseOrThrow } from "../../inventory-ops/helpers"

// Running costs: virtual assistants and staff pay, software, rent, overhead, card fees. Pay lives ONLY here, never on
// a store login and never in staff metadata. Seeing what each person is paid needs costs.pay_view (owner, accountant);
// anyone else with costs.view gets neither entries nor any total: a total can be differenced against edits or over time.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const db = dbOf(req.scope)
  const seesPay = await callerCan(req, "costs.pay_view")
  const all = await loadOperatingCosts(db)
  const today = dayKey(Date.now())
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10)
  const total30 = all.reduce((sum, c) => sum + costOverRange(c, from, today, 0), 0)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({
    pay_visible: seesPay,
    total_30_days_cents: seesPay ? microToCents(total30) : null,
    note: "Percent-of-sales entries are priced from revenue in the profit report, not here.",
    entries: (seesPay ? all : []).map((c) => {
      const monthly = approxMonthlyMicro(c)
      return { ...c, about_per_month_cents: monthly === null ? null : microToCents(monthly) }
    }),
  })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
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
  const id = await insertOperating(dbOf(req.scope), {
    kind: body.kind, name: body.name, basis: body.basis, amount,
    hours_per_week: body.hours_per_week ?? null, start_date: body.start_date, end_date: body.end_date ?? null, note: body.note ?? null,
  })
  res.status(201).json({ id })
}
