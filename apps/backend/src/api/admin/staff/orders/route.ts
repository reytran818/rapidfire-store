import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { getOrdersListWorkflow } from "@medusajs/core-flows"
import { loadPaidCheckTotal } from "../../../../modules/cashapp-payment/lib/fulfillment-guard"
import { orderDeskSignals, orderPaymentSignals } from "../../../../lib/staff/order-desk"
import { orderDeliveryView } from "../../../../lib/delivery/orders"
import { MedusaError } from "@medusajs/framework/utils"
import { dbOf } from "../../../../lib/inventory/settle"
import { findOrderIdsByNumber } from "../../../../lib/staff/order-number"
import { intParam, strParam } from "../../../../lib/staff/http"
import { inView, isImportedHistory, isOrderView, listRows, SCAN_CAP, SCAN_PAGE } from "../../../../lib/staff/order-views"

type Row = { payment_collections?: Parameters<typeof orderPaymentSignals>[0]["payment_collections"]; id: string; display_id: number; custom_display_id?: string | null; number?: string; imported?: boolean; status: string; payment_status: string; fulfillment_status: string; created_at: string; total: number; currency_code: string; delivery_window?: string | null }

const ROW_FIELDS = ["id", "display_id", "custom_display_id", "metadata", "status", "payment_status", "fulfillment_status", "created_at", "total", "currency_code", "items.quantity", "items.detail.quantity", "items.detail.fulfilled_quantity", "fulfillments.shipped_at", "fulfillments.canceled_at", "payment_collections.payments.provider_id", "payment_collections.payments.amount", "payment_collections.payments.raw_amount", "payment_collections.payments.captured_at", "payment_collections.payments.canceled_at"]

// Exact match on the number a customer quotes: the old order number (`custom_display_id`) or Medusa's own `display_id`.
// Any status, imported history included (flagged `imported`); at most 5 orders. Read-only, ids and numbers only.
async function lookupByNumber(req: AuthenticatedMedusaRequest, number: string): Promise<Row[]> {
  const ids = await findOrderIdsByNumber(dbOf(req.scope), number)
  if (!ids.length) {
    return []
  }
  const { result } = await getOrdersListWorkflow(req.scope).run({
    input: { fields: ROW_FIELDS, variables: { filters: { id: ids, is_draft_order: false }, skip: 0, take: 5, order: { created_at: "DESC" } } },
  })
  const data = listRows<Row & { metadata?: Record<string, unknown> | null }>(result)
  return Promise.all(data.map((row) => toRow(req, row)))
}

async function toRow(req: AuthenticatedMedusaRequest, row: Row & { metadata?: Record<string, unknown> | null }): Promise<Row> {
  const delivery = await orderDeliveryView(req.scope, row.id)
  // The workflow returns whole orders (items, addresses): hand the page only what it shows.
  return {
    ...orderDeskSignals(row, delivery),
    delivery_window: delivery?.label ?? null,
    id: row.id,
    display_id: row.display_id,
    custom_display_id: row.custom_display_id ?? null,
    number: String(row.custom_display_id ?? row.display_id),
    imported: isImportedHistory(row as never),
    status: row.status,
    ...orderPaymentSignals({ ...row, total: await loadPaidCheckTotal(req.scope, row.id) }),
    fulfillment_status: row.fulfillment_status,
    created_at: row.created_at,
    total: row.total,
    currency_code: row.currency_code,
  }
}

// GET /admin/staff/orders?number=1234
//   Find an order by the number the customer quotes (exact, see lookupByNumber); view and cursor are ignored.
// GET /admin/staff/orders?view=fulfil|ship|open&limit=30&cursor=0
// The orders behind the Order tools page, newest first. Imported history (isLegacyOrder facts) is never listed: it has no
// fulfillments, so it would look unfulfilled and fulfilling it would move stock. Scans at most 600 open orders per request (bounded) and returns
// `next_cursor` when there may be more. Ids, dates, statuses and totals only: no names, emails or addresses.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const number = strParam(req.query.number, 40)
  if (number) {
    res.json({ number, orders: await lookupByNumber(req, number), next_cursor: null })
    return
  }
  const view = strParam(req.query.view, 10) ?? "fulfil"
  if (!isOrderView(view)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "view must be fulfil, ship or open")
  }
  const limit = intParam(req.query.limit, 30, 1, 50)
  let cursor = intParam(req.query.cursor, 0, 0, 1_000_000)
  const found: Row[] = []
  let scanned = 0
  let exhausted = false
  while (found.length < limit && scanned < SCAN_CAP) {
    // Medusa's own list workflow (what GET /admin/orders runs): it also computes payment_status and fulfillment_status.
    const { result } = await getOrdersListWorkflow(req.scope).run({
      input: {
        fields: ROW_FIELDS,
        variables: { filters: { status: ["pending"], is_draft_order: false }, skip: cursor, take: SCAN_PAGE, order: { created_at: "DESC" } },
      },
    })
    const data = listRows<Row & { metadata?: Record<string, unknown> | null; custom_display_id?: string | null }>(result)
    for (const [index, row] of data.entries()) {
      if (found.length >= limit) {
        // stop mid-page: resume right after the last row we returned
        cursor += index
        res.json({ view, orders: found, next_cursor: cursor })
        return
      }
      if (inView(view, row)) {
        found.push(await toRow(req, row))
      }
    }
    scanned += data.length
    cursor += data.length
    if (data.length < SCAN_PAGE) {
      exhausted = true
      break
    }
  }
  res.json({ view, orders: found, next_cursor: exhausted ? null : cursor })
}
