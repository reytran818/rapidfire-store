import { type KnexLike, rowsOf } from "../inventory/ledger-store"

export const NUMBER_LOOKUP_MAX = 5

/**
 * Ids of the orders (any status, imported history included, drafts excluded) whose old order number (`custom_display_id`)
 * equals `number`, or whose Medusa `display_id` equals it when it is all digits without leading zeros ("077" is not 77). Exact match, at most 5, newest first.
 * Plain SQL on purpose: the order graph's filter support for `custom_display_id` is not relied on.
 */
export async function findOrderIdsByNumber(db: KnexLike, number: string): Promise<string[]> {
  const digits = /^[0-9]{1,9}$/.test(number) && String(Number(number)) === number ? Number(number) : null
  const rows = rowsOf(
    await db.raw(
      `select o.id from "order" o
        where o.deleted_at is null and o.is_draft_order = false
          and (o.custom_display_id = ? or (?::int is not null and o.display_id = ?::int))
        order by o.created_at desc, o.id asc
        limit ?`,
      [number, digits, digits, NUMBER_LOOKUP_MAX]
    )
  )
  return rows.map((r) => r.id as string)
}
