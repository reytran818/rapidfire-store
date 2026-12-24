import { reconcileLevel } from "../ledger"
import { knexLedgerStore, type KnexLike } from "../ledger-store"
import { planRestock } from "../restock/match"
import { parseRestockGrid } from "../restock/sheet"
import { MAX_RESTOCK_ROWS } from "../restock/types"

describe("receiving notes persisted by the SQL ledger adapter", () => {
  it.each(["half_gram", null] as const)("preserves complete notes for %s stock, including a full file", async (stockUnit) => {
    const item = { inventory_item_id: "pool", sku: "stock-pool", title: "Stock", stock_unit: stockUnit, stocked: 10, reserved: 0, variants: [] }
    const key = { inventory_item_id: item.inventory_item_id, location_id: "warehouse" }
    const first = "A".repeat(500)
    const last = "B".repeat(500)
    // Cover a single row, label overhead alone, multiple full notes, and the row limit.
    const cases = [[first], [first, ""], [first, last], Array.from({ length: MAX_RESTOCK_ROWS }, (_, i) => `${i}:`.padEnd(500, "x"))]
    for (const notes of cases) {
      const { rows } = parseRestockGrid([
        ["sku", "quantity", "mode", "note"],
        ...notes.map((note) => [item.sku, stockUnit ? "1 g" : "1", "add", note]),
      ])
      const plan = planRestock(rows, { items: [item] }, "add")
      expect(plan.items).toHaveLength(1)
      expect(plan.rows.every((row) => row.errors.length === 0)).toBe(true)
      const change = plan.items[0]
      const expected = notes.length === 1 ? first : notes.flatMap((note, i) => note ? [`Row ${i + 2}: ${note}`] : []).join("\n")
      const raw = jest.fn(async (sql: string, bindings: readonly unknown[] = []) => {
        if (sql.includes("insert into inventory_movement")) {
          return { rows: [{ ...key, id: "movement", created_at: "2026-10-16T00:00:00.000Z", note: bindings[15] }] }
        }
        if (sql.includes("from inventory_level")) return { rows: [{ stocked: change.after, reserved: 0 }] }
        if (sql.includes("from inventory_movement")) return { rows: [{ stocked_after: item.stocked, reserved_after: 0, created_at: "2026-10-15T00:00:00.000Z" }] }
        if (sql.includes("from inventory_item")) return { rows: [{ sku: item.sku, title: item.title }] }
        if (sql.includes("pg_advisory_xact_lock")) return { rows: [] }
        throw new Error("Unexpected ledger query")
      })
      const db: KnexLike = { raw, transaction: async (fn) => fn(db) }
      const saved = await reconcileLevel(knexLedgerStore(db), key, {
        source: "tool", reason: "restock_import", import_id: "import", note: change.note,
      })
      const inserts = raw.mock.calls.filter(([sql]) => sql.includes("insert into inventory_movement"))
      expect(inserts).toHaveLength(1)
      expect(inserts[0][0]).toContain("ref, note, metadata")
      // Assert the actual SQL binding, beyond the context passed to reconcileLevel.
      expect(inserts[0][1]?.[15]).toBe(expected)
      expect(saved[0].note).toBe(expected)
    }
  })
})
