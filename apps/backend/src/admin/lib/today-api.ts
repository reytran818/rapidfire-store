import { useQuery } from "@tanstack/react-query"
import { listAwaiting } from "../routes/cashapp-payments/cashapp-api"
import { getComplianceDates } from "./compliance-api"
import { getEmailLog } from "./email-api"
import { getDashboard, listLowStock, listPackable, money } from "./inventory-api"
import { mayFetch, TILE_PERMISSIONS, type NextUpInput, type Permissions } from "./nav-model"

// One small query per tile, so a slow or refused source never blanks the others. Each reads one bounded page
// (50 rows or a count of 1): nothing here reads orders, customers or ledger rows without a limit.

const ROWS = 50
export const REFRESH_MS = 60_000

const hoursSince = (iso: string | null | undefined, now = Date.now()) => {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? Math.max(0, (now - t) / 3_600_000) : null
}

const opts = (enabled: boolean) => ({ enabled, refetchInterval: REFRESH_MS, refetchOnWindowFocus: true, retry: 1, staleTime: 15_000 })

export function useTodayData(permissions: Permissions) {
  const cashApp = useQuery({
    queryKey: ["today", "cashapp"],
    ...opts(mayFetch(permissions, TILE_PERMISSIONS.cashApp)),
    queryFn: async () => {
      const r = await listAwaiting(0, 200)
      const waiting = r.payments.filter((p) => p.status === "awaiting_payment")
      const ages = waiting.map((p) => p.age_hours).filter((h): h is number => h != null)
      return {
        // r.count also holds canceled-payment rows that are not "waiting", so it is never used as the number.
        // A full page means there may be more: show a lower bound ("N+") rather than a guess.
        count: waiting.length,
        atLeast: r.payments.length < r.count && r.payments.length >= 200,
        oldestHours: ages.length ? Math.max(...ages) : null,
        rows: waiting.map((p) => ({
          number: p.display_id != null ? `#${p.display_id}` : (p.reference ?? p.payment_id),
          amount: money(p.amount_cents),
          ageHours: p.age_hours,
        })),
      }
    },
  })
  const pack = useQuery({
    queryKey: ["today", "pack"],
    ...opts(mayFetch(permissions, TILE_PERMISSIONS.pack)),
    queryFn: async () => {
      const r = await listPackable(0, ROWS, true)
      const paid = r.orders.filter((o) => o.paid)
      const rows = paid.map((o) => ({ number: o.number.startsWith("#") ? o.number : `#${o.number}`, units: o.units_to_pack, ageHours: hoursSince(o.paid_at) }))
      const ages = rows.map((x) => x.ageHours).filter((h): h is number => h != null)
      return { count: r.count, oldestHours: ages.length ? Math.max(...ages) : null, rows }
    },
  })
  const stock = useQuery({
    queryKey: ["today", "stock"],
    ...opts(mayFetch(permissions, TILE_PERMISSIONS.stock)),
    queryFn: async () => {
      const r = await listLowStock({ state: "attention", limit: 1 })
      return { out: r.counts.out, low: r.counts.low }
    },
  })
  const emails = useQuery({
    queryKey: ["today", "emails"],
    ...opts(mayFetch(permissions, TILE_PERMISSIONS.emails)),
    queryFn: async () => ({ failed: (await getEmailLog({ status: "failure", limit: 1 })).count }),
  })
  const sales = useQuery({
    queryKey: ["today", "sales"],
    ...opts(mayFetch(permissions, TILE_PERMISSIONS.sales)),
    queryFn: async () => {
      const d = await getDashboard({ include_legacy: true, exclude_testers: true })
      return {
        today: { cents: d.windows.today.counted.revenue_cents, orders: d.windows.today.counted.orders },
        week: { cents: d.windows.last_7_days.counted.revenue_cents, orders: d.windows.last_7_days.counted.orders },
      }
    },
  })
  const deadlines = useQuery({
    queryKey: ["today", "deadlines"],
    ...opts(mayFetch(permissions, TILE_PERMISSIONS.deadlines)),
    queryFn: async () => {
      const r = await getComplianceDates()
      return {
        overdue: r.counts.overdue,
        dueSoon: r.counts.due_soon,
        rows: r.dates.filter((d) => d.status === "overdue" || d.status === "due_soon").map((d) => ({ title: d.title, dueDate: d.due_date, daysUntil: d.days_until })),
      }
    },
  })
  const nextUpInput: NextUpInput = {
    cashApp: cashApp.data ?? null,
    pack: pack.data ?? null,
    stock: stock.data ?? null,
    failedEmails: emails.data?.failed ?? null,
    deadlines: deadlines.data ?? null,
  }
  return { cashApp, pack, stock, emails, sales, deadlines, nextUpInput }
}
