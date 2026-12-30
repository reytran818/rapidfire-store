import { isFullyRefunded, isOrderPaid, paymentMoneyJsonSql, PAID_CHECK_TOTAL_SQL, type GuardedPayment } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import { isLegacyOrder } from "../email/order-view"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { pgArray } from "../inventory/settle"
import type { PackLine } from "./group"

// What a printed pick or pack list may include. The selection screen already shows "Not paid yet", but a list can be built
// from any order ids, so the list itself decides: canceled, draft, archived and imported orders are dropped, and an order the
// fulfillment guard calls unpaid stays in the per-order section with a "do not pack" banner and out of the combined pick list.

export type PackOrderStatus = {
  order_id: string
  status: string
  imported: boolean
  paid: boolean
  provider_id: string | null
  /** Refunded in full (the shared rule): nothing new is packed for it. */
  refunded?: boolean
}

const DROPPED = new Set(["canceled", "draft", "archived"])

/** The reason an order is left off the list, or null. Pure. */
export function droppedReason(s: PackOrderStatus | undefined): string | null {
  if (!s) return "not found"
  if (DROPPED.has(s.status)) return s.status
  if (s.imported) return "imported history"
  if (s.refunded) return "refunded in full"
  return null
}

export function splitPackLines(
  lines: readonly PackLine[],
  statuses: ReadonlyMap<string, PackOrderStatus>
): { shown: PackLine[]; pick: PackLine[]; unpaid_order_ids: string[]; dropped: Array<{ order_id: string; reason: string }> } {
  const shown: PackLine[] = []
  const pick: PackLine[] = []
  const unpaid = new Set<string>()
  const dropped = new Map<string, string>()
  for (const line of lines) {
    const s = statuses.get(line.order_id)
    const reason = droppedReason(s)
    if (reason) {
      dropped.set(line.order_id, reason)
      continue
    }
    shown.push(line)
    if (s!.paid) {
      pick.push(line)
    } else {
      unpaid.add(line.order_id)
    }
  }
  return { shown, pick, unpaid_order_ids: [...unpaid], dropped: [...dropped].map(([order_id, reason]) => ({ order_id, reason })) }
}

/** Status, imported flag and the guard's paid rule for each requested order, in one query. */
export async function loadPackOrderStatuses(db: KnexLike, orderIds: string[]): Promise<Map<string, PackOrderStatus>> {
  const out = new Map<string, PackOrderStatus>()
  if (!orderIds.length) return out
  const rows = rowsOf(
    await db.raw(
      `select o.id, o.status, o.is_draft_order, o.custom_display_id, o.metadata,
              ${PAID_CHECK_TOTAL_SQL.replace("= ?", "= o.id")} as total,
              (select coalesce(json_agg(json_build_object('provider_id', p.provider_id, 'amount', p.amount, 'raw_amount', p.raw_amount,
                                                          'captured_at', p.captured_at, 'canceled_at', p.canceled_at, ${paymentMoneyJsonSql("p")}) order by p.created_at, p.id), '[]'::json)
                 from order_payment_collection opc
                 join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
                 join payment_collection pc on pc.id = opc.payment_collection_id and pc.deleted_at is null
                where opc.order_id = o.id and opc.deleted_at is null) as payments
         from "order" o where o.id = any(?::text[]) and o.deleted_at is null`,
      [pgArray(orderIds)]
    )
  )
  for (const r of rows) {
    const payments = (r.payments as GuardedPayment[] | null) ?? []
    out.set(r.id, {
      order_id: r.id,
      status: r.is_draft_order ? "draft" : String(r.status),
      imported: isLegacyOrder({ custom_display_id: r.custom_display_id, metadata: r.metadata }),
      paid: isOrderPaid({ total: r.total, payment_collections: [{ payments }] }),
      refunded: isFullyRefunded({ total: r.total, payment_collections: [{ payments }] }),
      provider_id: methodProvider(payments),
    })
  }
  return out
}

/** The payment method to show: the newest NON-canceled payment, else the newest payment of any kind (a canceled retry never hides the live one). Pure; the list is oldest first. */
export function methodProvider(payments: Array<GuardedPayment & { created_at?: unknown }>): string | null {
  const live = payments.filter((p) => !p.canceled_at)
  const pool = live.length ? live : payments
  return pool.length ? pool[pool.length - 1].provider_id : null
}
