import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { buyingLines, buyingListCsv } from "../../../../lib/forecasting/csv"
import { callerCan } from "../../../../lib/costing/access"
import { loadAverages } from "../../../../lib/costing/store"
import { unitMicro } from "../../../../lib/costing/receipt"
import { dbOf } from "../../../../lib/inventory/settle"
import { countWaiting } from "../../../../lib/stock-alerts/waiting"
import { loadLatest, parseOrThrow } from "../helpers"

const BodySchema = z
  .object({
    // inventory_item_id -> quantity staff settled on (0 drops the line)
    quantities: z.record(z.string().min(1).max(100), z.number().multipleOf(0.5).min(0).max(100_000)).default({}),
  })
  .strict()

async function send(req: AuthenticatedMedusaRequest, res: MedusaResponse, quantities: Record<string, number>) {
  const { run, items } = await loadLatest(req)
  const lines = buyingLines(items, quantities)
  // Cost columns are staff-only: added only for a caller who may see costs (costs.view).
  let costs: Map<string, { unit_micro: number | null; last_supplier: string | null }> | undefined
  if (await callerCan(req, "costs.view")) {
    const averages = await loadAverages(dbOf(req.scope), lines.map((l) => l.item.inventory_item_id))
    costs = new Map(lines.map((l) => [l.item.inventory_item_id, { unit_micro: unitMicro(averages.get(l.item.inventory_item_id) ?? null), last_supplier: averages.get(l.item.inventory_item_id)?.last_supplier ?? null }]))
  }
  // Counts only; a failed read leaves the column blank and never breaks the download.
  const waiting = await countWaiting(req.scope as never, [...new Set(lines.map((l) => l.item.product_id))]).catch(() => null)
  const csv = buyingListCsv(lines, costs, waiting?.by_product ?? {})
  const day = new Date(run.built_at).toISOString().slice(0, 10)
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="buying-list-${day}.csv"`)
  res.setHeader("Cache-Control", "private, no-store")
  // BOM so Excel reads the UTF-8 reasons correctly.
  res.send("﻿" + csv)
}

// GET /admin/forecasting/buying-list.csv: the suggested quantities, grouped by supplier.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await send(req, res, {})
}

// POST /admin/forecasting/buying-list.csv { quantities: { [inventory_item_id]: qty } }
// The same list with the quantities staff edited on the Buying page.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(BodySchema, req.body)
  await send(req, res, body.quantities)
}
