import { type Attribution, classifyChange, type MovementReason, NO_ATTRIBUTION } from "./reasons"

// The movement ledger's core: given the state of a stock level now and the last
// ledger row for it, append the row that explains the difference. Pure over a
// small store interface (a Knex-backed one is in ledger-store.ts), so the rules
// are unit tested with an in-memory fake.
//
// Invariants: rows of one level chain (a row's *_before is the previous row's
// *_after); nothing is ever updated or deleted; a call that finds no difference
// writes nothing, so replayed events, the reconcile job and our own tools never
// double count.

export type LevelKey = { inventory_item_id: string; location_id: string }

export type LevelState = { stocked: number; reserved: number }

export type MovementRow = LevelKey & {
  id: string
  created_at: string
  sku: string | null
  item_title: string | null
  reason: MovementReason
  source: MovementSource
  stocked_before: number
  stocked_after: number
  reserved_before: number
  reserved_after: number
  actor_id: string | null
  order_id: string | null
  import_id: string | null
  ref: string | null
  note: string | null
  metadata?: Record<string, unknown> | null
}

export type MovementSource = "event" | "tool" | "job" | "script"

/** What the caller knows about a change. Everything is optional; unknown parts are inferred. */
export type MovementContext = {
  metadata?: Record<string, unknown> | null
  reason?: MovementReason
  source?: MovementSource
  actor_id?: string | null
  order_id?: string | null
  import_id?: string | null
  ref?: string | null
  note?: string | null
  /**
   * The level did not exist before this call (an inventory-level.created event):
   * a first row is then 0 -> now instead of a baseline.
   */
  created?: boolean
  /** The state to assume when no row exists yet (our own tools read it before they write). */
  assumed_before?: LevelState
}

export type LedgerTx = {
  /** The live level, or null when it does not exist. */
  currentLevel(key: LevelKey): Promise<LevelState | null>
  /** The newest ledger row of the level. */
  lastMovement(key: LevelKey): Promise<(LevelState & { created_at: string }) | null>
  itemInfo(itemId: string): Promise<{ sku: string | null; item_title: string | null }>
  attribution(key: LevelKey, since: string | null): Promise<Attribution>
  insert(row: Omit<MovementRow, "id" | "created_at">): Promise<MovementRow>
}

export type LedgerStore = {
  /** Runs `fn` in one transaction holding the level's advisory lock. */
  withLevelLock<T>(key: LevelKey, fn: (tx: LedgerTx) => Promise<T>): Promise<T>
}

const round = (n: number) => Math.round(n)

/**
 * Brings the ledger of one level up to date. Returns the rows written (0, 1 or
 * 2: a baseline row and the change).
 */
export async function reconcileLevel(
  store: LedgerStore,
  key: LevelKey,
  context: MovementContext = {}
): Promise<MovementRow[]> {
  return store.withLevelLock(key, async (tx) => {
    const written: MovementRow[] = []
    const current = await tx.currentLevel(key)
    let last = await tx.lastMovement(key)
    const source = context.source ?? "event"

    if (!current) {
      if (last && (last.stocked !== 0 || last.reserved !== 0)) {
        const info = await tx.itemInfo(key.inventory_item_id)
        written.push(
          await tx.insert({
            ...key,
            ...info,
            reason: "level_removed",
            source,
            stocked_before: last.stocked,
            stocked_after: 0,
            reserved_before: last.reserved,
            reserved_after: 0,
            actor_id: context.actor_id ?? null,
            order_id: null,
            import_id: context.import_id ?? null,
            ref: context.ref ?? null,
            note: context.note ?? null,
            metadata: context.metadata ?? null,
          })
        )
      }
      return written
    }

    const now: LevelState = { stocked: round(current.stocked), reserved: round(current.reserved) }
    const info = await tx.itemInfo(key.inventory_item_id)

    if (!last) {
      const start: LevelState = context.created
        ? { stocked: 0, reserved: 0 }
        : (context.assumed_before ?? now)
      const isBaseline = !context.created
      written.push(
        await tx.insert({
          ...key,
          ...info,
          reason: isBaseline ? "baseline" : "level_created",
          source,
          stocked_before: start.stocked,
          stocked_after: isBaseline ? start.stocked : now.stocked,
          reserved_before: start.reserved,
          reserved_after: isBaseline ? start.reserved : now.reserved,
          actor_id: context.actor_id ?? null,
          order_id: null,
          import_id: context.import_id ?? null,
          ref: context.ref ?? null,
          note: isBaseline ? "First time this level was seen; earlier history is not recorded." : (context.note ?? null),
        })
      )
      if (!isBaseline) {
        return written
      }
      last = { ...start, created_at: written[0].created_at }
    }

    const before: LevelState = { stocked: round(last.stocked), reserved: round(last.reserved) }
    const deltas = { stocked: now.stocked - before.stocked, reserved: now.reserved - before.reserved }
    if (deltas.stocked === 0 && deltas.reserved === 0 && context.reason !== "unit_conversion") {
      return written
    }

    let reason = context.reason
    let orderId = context.order_id ?? null
    if (!reason) {
      const attribution = await tx.attribution(key, last.created_at).catch(() => NO_ATTRIBUTION)
      const classified = classifyChange(deltas, attribution)
      reason = classified.reason
      orderId = orderId ?? classified.order_id
      // A person's edit made through the admin carries the actor but no reason: it is a staff edit.
      if (reason === "unattributed" && context.actor_id) {
        reason = "staff_edit"
      }
    }

    // A reason supplied by an order/return handler is still inferred: its
    // action and reservation evidence commit separately from physical stock.
    // Keep this provenance on the immutable row even when an actor is known.
    const inferred = deltas.stocked !== 0 && [
      "order_fulfilled", "order_canceled", "fulfillment_canceled", "return_restock",
    ].includes(reason)
    written.push(
      await tx.insert({
        ...key,
        ...info,
        reason,
        source,
        stocked_before: before.stocked,
        stocked_after: now.stocked,
        reserved_before: before.reserved,
        reserved_after: now.reserved,
        actor_id: context.actor_id ?? null,
        order_id: orderId,
        import_id: context.import_id ?? null,
        ref: context.ref ?? null,
        note: context.note ?? null,
        metadata: inferred ? { ...context.metadata, attribution_inferred: true } : context.metadata ?? null,
      })
    )
    return written
  })
}
