import type { IEventBusModuleService, Message } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { rowsOf } from "../ledger-store"
import { dbOf } from "../settle"

type Scope = { resolve<T = unknown>(key: string): T }
export type ImportResultField = "applied" | "rollback"
type Delivery = { pending: boolean; messages: Message[] }

/**
 * Transactional outbox in the server-owned import JSON. A row lock serializes
 * delivery across workers. Publication is at least once: a crash after emit but
 * before acknowledgement can repeat an event, which inventory consumers reconcile.
 */
export async function deliverStockImportEvents(scope: Scope, importId?: string) {
  const db = dbOf(scope)
  const candidates = rowsOf(await db.raw(`select id, applied, rollback from stock_import
    where deleted_at is null and ((applied -> 'event_delivery' ->> 'pending') = 'true'
      or (rollback -> 'event_delivery' ->> 'pending') = 'true')
      ${importId ? "and id = ?" : ""}
    order by updated_at asc nulls first, id limit 50`, importId ? [importId] : []))
  const counts = { delivered: 0, failed: 0 }
  for (const candidate of candidates) {
    try {
      const result = await db.transaction(async (trx) => {
        const [record] = rowsOf(await trx.raw("select id, applied, rollback from stock_import where id = ? and deleted_at is null for update skip locked", [candidate.id]))
        const result = { delivered: 0, failed: 0 }
        if (!record) return result
        for (const field of ["applied", "rollback"] as const) {
          const delivery = record[field]?.event_delivery as Delivery | undefined
          if (!delivery?.pending) continue
          try {
            await scope.resolve<IEventBusModuleService>(Modules.EVENT_BUS).emit(delivery.messages, { internal: true })
          } catch {
            result.failed++
            continue
          }
          await trx.raw(`update stock_import set ${field} = jsonb_set(${field}, '{event_delivery,pending}', 'false'::jsonb), updated_at = clock_timestamp() where id = ?`, [candidate.id])
          result.delivered++
        }
        // Rotate failed records so a broken delivery cannot starve newer work.
        if (result.failed) await trx.raw("update stock_import set updated_at = clock_timestamp() where id = ?", [candidate.id])
        return result
      })
      counts.delivered += result.delivered
      counts.failed += result.failed
    } catch {
      // A failed acknowledgement leaves pending=true for the next job run.
      counts.failed++
    }
  }
  return counts
}
