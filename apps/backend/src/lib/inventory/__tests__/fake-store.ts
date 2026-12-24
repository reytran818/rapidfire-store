import type { LedgerStore, LedgerTx, LevelKey, LevelState, MovementRow } from "../ledger"
import type { Attribution } from "../reasons"

// In-memory LedgerStore: the live levels a test sets, the rows written, and the
// reservation facts the next attribution call returns.
export class FakeLedger {
  levels = new Map<string, LevelState>()
  rows: MovementRow[] = []
  attribution: Attribution = { created: [], removed: [] }
  items = new Map<string, { sku: string | null; item_title: string | null }>()
  private clock = 1_700_000_000_000
  private seq = 0
  private chain: Promise<unknown> = Promise.resolve()

  key(k: LevelKey) {
    return `${k.inventory_item_id}|${k.location_id}`
  }

  setLevel(k: LevelKey, state: LevelState | null) {
    if (state) this.levels.set(this.key(k), state)
    else this.levels.delete(this.key(k))
  }

  rowsOf(k: LevelKey) {
    return this.rows.filter((r) => r.inventory_item_id === k.inventory_item_id && r.location_id === k.location_id)
  }

  store: LedgerStore = {
    withLevelLock: (_key, fn) => {
      // Serialised like the advisory lock.
      const run = this.chain.then(() => this.run(fn))
      this.chain = run.catch(() => undefined)
      return run
    },
  }

  private run<T>(fn: (tx: LedgerTx) => Promise<T>): Promise<T> {
    {
      const tx: LedgerTx = {
        currentLevel: async (k) => this.levels.get(this.key(k)) ?? null,
        lastMovement: async (k) => {
          const last = this.rowsOf(k).at(-1)
          return last ? { stocked: last.stocked_after, reserved: last.reserved_after, created_at: last.created_at } : null
        },
        itemInfo: async (id) => this.items.get(id) ?? { sku: `${id}-sku`, item_title: `${id} title` },
        attribution: async () => this.attribution,
        insert: async (row) => {
          this.clock += 1000
          const saved: MovementRow = { ...row, id: `invmv_${++this.seq}`, created_at: new Date(this.clock).toISOString() }
          this.rows.push(saved)
          return saved
        },
      }
      return fn(tx)
    }
  }
}

export const KEY: LevelKey = { inventory_item_id: "iitem_1", location_id: "sloc_1" }
