import { cachedOrderFacts } from "../reports/facts"
import { countedInRange, netRevenue } from "../reports/summarize"
import type { ReportParams } from "../reports/types"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { dbOf } from "../inventory/settle"
import { type LineSnapshot, orderCost, effectiveLineCost, scaleParts, snapshotsCoverLines } from "./cogs"
import { microToCents } from "./micro"
import { buildProfit, groupProfitLines, type ProfitLine, type ProfitOrder } from "./profit"
import { type OperatingCost, summarizeRunning } from "./running"
import { pgArray } from "./store"

type Scope = { resolve<T = unknown>(key: string): T }

export async function loadOperatingCosts(db: KnexLike): Promise<OperatingCost[]> {
  return rowsOf(await db.raw(`select id, kind, name, basis, amount::text as amount, hours_per_week, start_date, end_date from operating_cost where deleted_at is null order by kind, name`)).map((r) => ({
    id: r.id, kind: r.kind, name: r.name, basis: r.basis, amount: Number(r.amount), hours_per_week: r.hours_per_week === null ? null : Number(r.hours_per_week), start_date: r.start_date, end_date: r.end_date ?? null,
  }))
}

/**
 * Profit for a range, from the same counted orders as the sales report, the cost snapshots taken when they were paid,
 * delivery costs and running costs. Staff only: the route that serves this needs costs.view.
 */
export async function loadProfitReport(scope: Scope, params: ReportParams) {
  const data = await loadProfitData(scope, params)
  return {
    profit: buildProfit(data.orders, data.running),
    cogs_breakdown: data.cogs_breakdown,
    by_product: groupProfitLines(data.product_lines, 10),
    by_supplier: groupProfitLines(data.supplier_lines, 10),
    running_lines: data.running.lines.map((l) => ({ ...l, cents: microToCents(l.micro) })),
  }
}

/**
 * The inputs of the profit report (counted orders with their cost, per-line profit lines keyed by product and by supplier,
 * running costs), so other staff views (the Dashboard) can regroup them with the same functions instead of new maths.
 */
export async function loadProfitData(scope: Scope, params: ReportParams) {
  const db = dbOf(scope)
  const facts = await cachedOrderFacts(scope)
  const counted = countedInRange(facts, params)
  const ids = counted.map((f) => f.id)
  const arr = pgArray(ids)

  const lineRows = ids.length === 0 ? [] : rowsOf(
    await db.raw(
      `select s.order_id, s.line_item_id, s.product_id, s.quantity, s.cost_micro::text as cost_micro, s.parts, s.supplier,
              li.product_title, li.variant_title, (li.unit_price * s.quantity)::float8 as line_revenue,
              coalesce(oi.return_received_quantity, 0)::float8 as returned
         from cost_sale_snapshot s
         join "order" o on o.id = s.order_id
         left join order_line_item li on li.id = s.line_item_id
         left join order_item oi on oi.item_id = s.line_item_id and oi.order_id = s.order_id and oi.version = o.version and oi.deleted_at is null
        where s.deleted_at is null and s.order_id = any(?::text[])`,
      [arr]
    )
  )
  // The order's CURRENT lines: the snapshot must cover exactly these, else the order's cost is unknown.
  const currentLines = ids.length === 0 ? [] : rowsOf(
    await db.raw(
      `select oi.order_id, oi.item_id as line_item_id, oi.quantity::float8 as quantity,
              li.product_id, li.product_title, (coalesce(oi.unit_price, li.unit_price) * oi.quantity)::float8 as line_revenue,
              coalesce(oi.return_received_quantity, 0)::float8 as returned
         from order_item oi join "order" o on o.id = oi.order_id and oi.version = o.version
         left join order_line_item li on li.id = oi.item_id
        where oi.deleted_at is null and oi.order_id = any(?::text[])`,
      [arr]
    )
  )
  const currentBy = new Map<string, Array<{ line_item_id: string; quantity: number }>>()
  for (const r of currentLines) currentBy.set(r.order_id, [...(currentBy.get(r.order_id) ?? []), { line_item_id: r.line_item_id, quantity: Math.round(Number(r.quantity)) }])
  const shipping = ids.length === 0 ? [] : rowsOf(
    await db.raw(
      `select os.order_id, sum(sm.amount)::float8 as charged
         from order_shipping os join "order" o on o.id = os.order_id and o.version = os.version
         join order_shipping_method sm on sm.id = os.shipping_method_id
        where os.order_id = any(?::text[]) and os.deleted_at is null group by os.order_id`,
      [arr]
    )
  )
  const deliveryRows = ids.length === 0 ? [] : rowsOf(await db.raw(`select order_id, cost_cents from order_delivery_cost where deleted_at is null and order_id = any(?::text[])`, [arr]))

  const linesByOrder = new Map<string, Array<LineSnapshot & { parts: any; line_item_id: string }>>()
  const profitLines: ProfitLine[] = []
  const supplierLines: ProfitLine[] = []
  let bulk = 0
  let materials = 0
  let labour = 0
  const snapsBy = new Map<string, Array<{ line_item_id: string; quantity: number }>>()
  for (const r of lineRows) snapsBy.set(r.order_id, [...(snapsBy.get(r.order_id) ?? []), { line_item_id: r.line_item_id, quantity: Math.round(Number(r.quantity)) }])
  const coveredOrders = new Set([...snapsBy.keys()].filter((id) => snapshotsCoverLines(currentBy.get(id) ?? [], snapsBy.get(id) ?? [])))
  // Allocate over ALL current lines, including those with no snapshot. Gross line prices are weights,
  // not revenue: all promotions, credit lines, shipping and refunds are already in the order total.
  const revenueByLine = new Map<string, number>()
  const revenueRowsByOrder = new Map<string, typeof currentLines>()
  for (const r of currentLines) {
    const rows = revenueRowsByOrder.get(r.order_id) ?? []
    rows.push(r)
    revenueRowsByOrder.set(r.order_id, rows)
  }
  for (const f of counted) {
    const rows = (revenueRowsByOrder.get(f.id) ?? []).sort((a, b) => String(a.line_item_id).localeCompare(String(b.line_item_id)))
    const weights = rows.map((r) => Math.max(0, Math.round(Number(r.line_revenue ?? 0) * 100)))
    const weight = weights.reduce((sum, n) => sum + n, 0)
    let cumulative = 0
    let allocated = 0
    rows.forEach((r, i) => {
      cumulative += weight > 0 ? weights[i] : 1
      const through = Math.round(netRevenue(f) * cumulative / (weight || rows.length))
      revenueByLine.set(r.line_item_id, through - allocated)
      allocated = through
    })
  }
  const snapshotByLine = new Map(lineRows.map((r) => [r.line_item_id, r]))
  for (const r of currentLines) {
    const stored = snapshotByLine.get(r.line_item_id)
    const snap: LineSnapshot = {
      quantity: Number(r.quantity),
      cost_micro: coveredOrders.has(r.order_id) && stored?.cost_micro != null ? Number(stored.cost_micro) : null,
      returned_quantity: Number(r.returned),
    }
    linesByOrder.set(r.order_id, [...(linesByOrder.get(r.order_id) ?? []), { ...snap, parts: stored?.parts, line_item_id: r.line_item_id }])
    const cost = effectiveLineCost(snap)
    const revenue = revenueByLine.get(r.line_item_id) ?? 0
    profitLines.push({ key: r.product_id ?? `title:${r.product_title}`, title: r.product_title ?? "Unknown product", units: snap.quantity, revenue_cents: revenue, cost_micro: cost })
    supplierLines.push({ key: stored?.supplier ?? "unknown", title: stored?.supplier ?? "Supplier not recorded", units: snap.quantity, revenue_cents: revenue, cost_micro: cost })
  }
  const chargedBy = new Map(shipping.map((r) => [r.order_id as string, Math.round(Number(r.charged) * 100)]))
  const deliveryBy = new Map(deliveryRows.map((r) => [r.order_id as string, r.cost_cents === null ? null : Number(r.cost_cents)]))

  const orders: ProfitOrder[] = counted.map((f) => {
    const lines = linesByOrder.get(f.id)
    const covered = coveredOrders.has(f.id)
    const cost = lines && lines.length > 0 ? (covered ? orderCost(lines) : { ...orderCost(lines), known: false }) : null
    if (lines && cost?.known && !f.legacy) {
      // The materials / labour / bulk split of what profit was computed on (orders with every line costed).
      for (const line of lines) {
        const p = scaleParts(line.parts ?? { bulk_micro: 0, materials_micro: 0, labour_micro: 0 }, line)
        bulk += p.bulk_micro
        materials += p.materials_micro
        labour += p.labour_micro
      }
    }
    return {
      id: f.id,
      revenue_cents: netRevenue(f),
      legacy: f.legacy,
      cost,
      shipping_charged_cents: chargedBy.get(f.id) ?? 0,
      delivery_cost_cents: deliveryBy.get(f.id) ?? null,
    }
  })
  const revenue = orders.reduce((s, o) => s + o.revenue_cents, 0)
  const operating = await loadOperatingCosts(db)
  const running = summarizeRunning(operating, params.from, params.to, revenue)
  const dayOf = new Map(counted.map((f) => [f.id, f.day]))
  return {
    orders: orders.map((o) => ({ ...o, day: dayOf.get(o.id) ?? "" })),
    running,
    cogs_breakdown: { materials_cents: microToCents(materials), labour_cents: microToCents(labour), bulk_cents: microToCents(bulk) },
    product_lines: profitLines,
    supplier_lines: supplierLines,
  }
}
