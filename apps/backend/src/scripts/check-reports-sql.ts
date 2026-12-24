import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { loadPackableOrders } from "../lib/packing/load"
import { listCaptureCandidates, loadCaptureCandidate } from "../modules/crypto-payment/lib/capture-container"
import { cachedOrderFacts, clearFactsCache, loadTopLines } from "../lib/reports/facts"
import { dbOf } from "../lib/inventory/settle"
import { buildPaymentRows, loadPaymentRows } from "../lib/reports/payments"
import { loadCustomers } from "../lib/exports/load"
import { loadAbandonedSummary } from "../lib/lifecycle/stats"
import { buildFlywheel } from "../lib/reports/flywheel/build"

// Runs the reporting, packing and export SQL against the local database through the same
// knex connection the admin routes use, so a syntax error (for example a stray `?`) shows here
// and not as a 500 in the admin. Read-only, counts only.
//
//   npx medusa exec ./src/scripts/check-reports-sql.ts
export default async function checkReportsSql({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  clearFactsCache()
  const facts = await cachedOrderFacts(container)
  const counted = facts.filter((f) => f.paid && f.status !== "canceled")
  const top = await loadTopLines(dbOf(container), counted.slice(0, 50).map((f) => f.id), 5)
  const paymentRows = await loadPaymentRows(dbOf(container), { from: "2020-01-01", to: "2026-12-31" })
  const exported = buildPaymentRows(paymentRows, facts, { from: "2020-01-01", to: "2026-12-31", include_legacy: true, exclude_testers: true, basis: "cash" })
  const packable = await loadPackableOrders(dbOf(container), { limit: 500, offset: 0 })
  // Parity: the paid_only filter (SQL) must admit exactly the unfiltered rows whose `paid` flag (the guard's rule) is true.
  const allPackable = await loadPackableOrders(dbOf(container), { limit: 100000, offset: 0 })
  const filtered = await loadPackableOrders(dbOf(container), { limit: 100000, offset: 0, paidOnly: true })
  const expectedPaid = allPackable.orders.filter((o) => o.paid).map((o) => o.id).sort()
  const gotPaid = filtered.orders.map((o) => o.id).sort()
  if (JSON.stringify(expectedPaid) !== JSON.stringify(gotPaid) || filtered.count !== expectedPaid.length) {
    throw new Error(`packing paid_only filter disagrees with the paid flag: ${expectedPaid.length} flagged paid, ${gotPaid.length} filtered (count ${filtered.count})`)
  }
  const customers = await loadCustomers(dbOf(container))
  const abandoned = await loadAbandonedSummary(dbOf(container))
  logger.info(`abandoned sql ok: ${abandoned.reminded} reminded carts`)
  // Flywheel: runs all ten bounded reads (visitors, dispatch, delivered, delivery setting, stock days, searches,
  // order notes, welcome setting, marketing sends, suppressions) over 26 weeks.
  const flywheel = await buildFlywheel({ db: dbOf(container), facts, now: Date.now(), weeks: 26, liveStock: null })
  logger.info(
    `flywheel sql ok: ${flywheel.metrics.length} metrics over ${flywheel.weeks.length} weeks`
  )
  // The crypto capture queries (list with and without each filter, and the single load).
  const db = dbOf(container)
  const open = await listCaptureCandidates(db, { orderId: null, createdAfter: null, limit: 5 })
  await listCaptureCandidates(db, { orderId: "order_sql_check", createdAfter: new Date(0), limit: 5 })
  await loadCaptureCandidate(db, "pay_sql_check")
  logger.info(
    `reports sql ok: ${open.length} open crypto captures, ${facts.length} order facts (${facts.filter((f) => f.legacy).length} imported), ${top.products.length} top products, ${exported.length} payment export rows, ${packable.count} packable orders, ${customers.length} customers`
  )
}
