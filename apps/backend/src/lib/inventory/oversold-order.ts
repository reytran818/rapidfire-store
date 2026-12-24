import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { isLegacyOrder } from "../email/order-view"
import { STAFF_MODULE } from "../../modules/staff"
import type StaffModuleService from "../../modules/staff/service"
import { alertStaff, describeProblems, ORDER_POOL_OVERSOLD_KIND, warnLine } from "./pool-stock-alert"
import { orderOwnEffect } from "./pool-stock-core"

// The stock check of a PLACED order. Runs from the completeCartWorkflow orderCreated hook
// (src/workflows/hooks/complete-cart-stock.ts, right after the order and its reservations exist, for paid AND unpaid
// orders) and from the 15-minute job (src/jobs/report-oversold-orders.ts), which repairs a hook that failed.
//
// Every order that is checked gets a RECORD, clean or not, so it is judged once and never again:
//  - a system staff note (kind "system", body starts "Stock check:") when a stock pool the order draws on is below zero
//    because of the order's own reservation (ownEffectProblems: judged at the location it reserved from, by reservation
//    order, so an honest order is not blamed for a later cart or a recount), together with an alert to staff; shown on the
//    order page;
//  - a hidden marker (kind "stock_ok") when nothing was wrong; the staff notes list leaves it out.
// Both live in the staff module's own table, never in order metadata, which the customer can read. The check and the writes
// run under a lock per order, so the hook and the job cannot both write. Deleting a note (there is no route for it) would
// make the job check the order again while it is younger than the job's window (2 hours), and alert again.
// The two callers judge differently. At placement (the hook) the order's own reservation is judged right after it was made. The
// repair job runs later, with today's stocked, so a recount or the fulfilment of a LATER order can still make an honest order look
// short: its alert and note therefore say only that a pool is below zero and ask staff to check the pool, never that this order
// oversold. Imported orders are never touched. The alert goes first and the record last, so a failure in between is retried and can
// only repeat an email that is deduplicated by its key.

export const STOCK_NOTE_PREFIX = "Stock check:"
const FLAGGED_KIND = "system"
const CLEAN_KIND = "stock_ok"
const NOTE_PAGE = 200
const ORDER_PAGE = 200

const REPAIR_CAVEAT =
  " Found by the repair check some time after placement, which cannot tell this order's own effect from a later recount or the fulfilment of a later order: check the pool."

type Scope = Pick<MedusaContainer, "resolve">
export type ReportOutcome = "reported" | "clean" | "already" | "skipped" | "retry"

type NoteRow = { target_id: string; kind?: string; body?: string }

/** Every stock record of these orders, read in pages (no cap). */
async function stockRecordsOf(staff: StaffModuleService, orderIds: string[]): Promise<NoteRow[]> {
  const rows: NoteRow[] = []
  for (let skip = 0; ; skip += NOTE_PAGE) {
    const page = (await staff.listStaffNotes(
      { target_type: "order", target_id: orderIds, kind: [FLAGGED_KIND, CLEAN_KIND] },
      { take: NOTE_PAGE, skip, order: { created_at: "ASC" } }
    )) as NoteRow[]
    rows.push(...page)
    if (page.length < NOTE_PAGE) {
      return rows
    }
  }
}

const isStockRecord = (n: NoteRow) => n.kind === CLEAN_KIND || String(n.body ?? "").startsWith(STOCK_NOTE_PREFIX)

async function withOrderLock<T>(container: Scope, orderId: string, job: () => Promise<T>): Promise<T> {
  const locking = container.resolve(Modules.LOCKING) as { execute<R>(key: string, job: () => Promise<R>, options: { timeout: number; expire: number }): Promise<R> }
  return locking.execute(`stock-check:${orderId}`, job, { timeout: 20, expire: 120 })
}

/**
 * Checks one order and records the result. `requireReservations` is for the job: an order that no longer holds a reservation
 * (fulfilled or canceled) cannot be judged, so it gets no record and is left alone.
 */
export async function reportOversoldOrder(
  container: Scope,
  orderId: string,
  options: { cartId?: string | null; requireReservations?: boolean; source?: "placement" | "repair" } = {}
): Promise<ReportOutcome> {
  const repair = options.source === "repair"
  return withOrderLock(container, orderId, async () => {
    const staff = container.resolve(STAFF_MODULE) as StaffModuleService
    if ((await stockRecordsOf(staff, [orderId])).some(isStockRecord)) {
      return "already"
    }
    const effect = await orderOwnEffect(container, orderId)
    if (!effect.stock || isLegacyOrder({ metadata: effect.stock.metadata, custom_display_id: effect.stock.custom_display_id } as never)) {
      return "skipped"
    }
    if (options.requireReservations && !effect.hasReservations) {
      return "skipped"
    }
    if (!effect.problems.length) {
      await staff.createStaffNotes({
        target_type: "order",
        target_id: orderId,
        body: `${STOCK_NOTE_PREFIX} no stock pool went below zero because of this order. Recorded automatically.`,
        author_id: null,
        kind: CLEAN_KIND,
      })
      return "clean"
    }
    const detail = describeProblems(effect.problems)
    const alerted = await alertStaff(
      container,
      {
        kind: ORDER_POOL_OVERSOLD_KIND,
        cart_id: options.cartId ?? null,
        order_id: orderId,
        reason: `A stock pool this order draws on is below zero: ${detail}.${repair ? REPAIR_CAVEAT : ""}`,
      },
      `ORDER STOCK POOL BELOW ZERO NEEDS STAFF ACTION ${orderId}: ${detail}`
    )
    if (!alerted) {
      return "retry"
    }
    await staff.createStaffNotes({
      target_type: "order",
      target_id: orderId,
      body: `${STOCK_NOTE_PREFIX} a stock pool this order draws on is below zero (${detail}). Count the stock, then restock or decide what to do with the order.${repair ? REPAIR_CAVEAT : ""} Recorded automatically.`,
      author_id: null,
      kind: FLAGGED_KIND,
    })
    return "reported"
  })
}

export type ScanResult = { scanned: number; unrecorded: number; reported: number; clean: number; skipped: number; failed: number; retry: number; agedOut: number }

/** The job runs every 15 minutes; an order leaves its window within one slice, so each unrecorded one is named in the log about once (twice at most). */
const AGE_OUT_SLICE_MINUTES = 20

/**
 * The job body: orders created in the last `windowHours` (default 2) that are not canceled and have no stock record yet
 * (the hook normally wrote one at placement). Pages through all of them.
 */
export async function scanRecentOrders(container: Scope, options: { now?: number; windowHours?: number } = {}): Promise<ScanResult> {
  const now = options.now ?? Date.now()
  const since = new Date(now - (options.windowHours ?? 2) * 3_600_000).toISOString()
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as { graph(a: Record<string, unknown>): Promise<{ data: Array<{ id: string }> }> }
  const staff = container.resolve(STAFF_MODULE) as StaffModuleService
  const result: ScanResult = { scanned: 0, unrecorded: 0, reported: 0, clean: 0, skipped: 0, failed: 0, retry: 0, agedOut: 0 }
  for (let skip = 0; ; skip += ORDER_PAGE) {
    const { data } = await query.graph({
      entity: "order",
      fields: ["id"],
      filters: { created_at: { $gte: since }, status: { $ne: "canceled" }, is_draft_order: false },
      pagination: { skip, take: ORDER_PAGE, order: { created_at: "DESC" } },
    })
    result.scanned += data.length
    const recorded = new Set((await stockRecordsOf(staff, data.map((o) => o.id))).filter(isStockRecord).map((n) => n.target_id))
    for (const { id } of data.filter((o) => !recorded.has(o.id))) {
      result.unrecorded++
      try {
        const outcome = await reportOversoldOrder(container, id, { requireReservations: true, source: "repair" })
        if (outcome === "reported") result.reported++
        else if (outcome === "retry") result.retry++
        else if (outcome === "clean" || outcome === "already") result.clean++
        else result.skipped++
      } catch (error) {
        result.failed++
        warnLine(container, `[pool-stock] could not check order ${id} for oversold pools: ${(error as Error).message}`)
      }
    }
    if (data.length < ORDER_PAGE) {
      break
    }
  }
  result.agedOut = await logAgedOut(container, staff, now, options.windowHours ?? 2)
  return result
}

/**
 * Orders that just left the window with no stock record (the hook failed and so did the job): one clear staff line each, so the
 * gap is not silent. Not canceled orders that still hold a reservation only.
 */
async function logAgedOut(container: Scope, staff: StaffModuleService, now: number, windowHours: number): Promise<number> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as { graph(a: Record<string, unknown>): Promise<{ data: Array<{ id: string }> }> }
  const to = new Date(now - windowHours * 3_600_000).toISOString()
  const from = new Date(now - windowHours * 3_600_000 - AGE_OUT_SLICE_MINUTES * 60_000).toISOString()
  let count = 0
  for (let skip = 0; ; skip += ORDER_PAGE) {
    const { data } = await query.graph({
      entity: "order",
      fields: ["id"],
      filters: { created_at: { $gte: from, $lt: to }, status: { $ne: "canceled" }, is_draft_order: false },
      pagination: { skip, take: ORDER_PAGE, order: { created_at: "DESC" } },
    })
    const recorded = new Set((await stockRecordsOf(staff, data.map((o) => o.id))).filter(isStockRecord).map((n) => n.target_id))
    for (const { id } of data.filter((o) => !recorded.has(o.id))) {
      // An order that holds no reservation (a draft-order conversion, the reseller API, or one fulfilled within the window) is not one the
      // hook checks, so it is not named. If that cannot be read it is named anyway.
      const held = await orderOwnEffect(container, id).then((e) => e.hasReservations, () => true)
      if (!held) {
        continue
      }
      count++
      warnLine(container, `ORDER STOCK CHECK NOT RECORDED ${id}: no stock record was written within ${windowHours} hours of placement; check the pools this order draws on`)
    }
    if (data.length < ORDER_PAGE) {
      return count
    }
  }
}
