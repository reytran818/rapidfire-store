import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { maskEmail } from "../../../lib/email/marketing-rules"
import { lifecycleService } from "../../../lib/email/preferences"
import { pageFromQuery } from "../../../lib/admin/paging"
import { dbOf } from "../../../lib/inventory/settle"
import { loadAbandonedSummary } from "../../../lib/lifecycle/stats"

// GET /admin/abandoned-carts?limit=&offset=
// Recovery stats and the carts that were sent a reminder (masked address, counts, value, status). The stats are one SQL
// aggregate over every row; the list is one page, newest first, with the total count. The checkout funnel
// (visits, carts, checkouts, purchases) lives in the Visitors dashboard; this page does not repeat it.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const svc = lifecycleService(req.scope)
  const { limit, offset } = pageFromQuery(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 200 })
  const [stats, [rows, total], settings] = await Promise.all([
    loadAbandonedSummary(dbOf(req.scope)),
    // The scheduled job owns recovery writes. Reads only show its persisted health.
    svc.listAndCountAbandonedCarts({}, { skip: offset, take: limit, order: { created_at: "DESC", id: "DESC" } }),
    svc.getSettings(),
  ])
  res.setHeader("Cache-Control", "private, no-store")
  res.json({
    stats,
    reconcile_failed: settings.recovery_reconcile_failed ?? false,
    recovery_checked_at: settings.recovery_checked_at ?? null,
    count: total,
    limit,
    offset,
    carts: (rows as any[]).map((r: any) => ({
      id: r.id,
      cart_id: r.cart_id,
      email: maskEmail(r.email),
      items: r.item_count,
      value_cents: r.value_cents,
      currency_code: r.currency_code,
      status: r.status,
      stop_reason: r.stop_reason,
      reminders_sent: r.reminders_sent,
      send_failures: r.send_failures,
      first_reminder_at: r.first_reminder_at,
      last_reminder_at: r.last_reminder_at,
      recovered_at: r.recovered_at,
      recovered_order_id: r.recovered_order_id,
      recovered_value_cents: r.recovered_value_cents,
    })),
  })
}
