import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import backfill from "../backfill-published-at"

describe("backfill-published-at migration script", () => {
  it("dates old published products by creation through a key-level write, and leaves dated and draft ones alone", async () => {
    const rows: Record<string, { id: string; status: string; created_at: string; metadata: Record<string, unknown> | null }> = {
      a: { id: "a", status: "published", created_at: "2026-01-05T00:00:00.000Z", metadata: { legacy_id: "x" } },
      b: { id: "b", status: "published", created_at: "2026-01-06T00:00:00.000Z", metadata: { published_at: "2026-02-01T00:00:00.000Z" } },
      c: { id: "c", status: "draft", created_at: "2026-01-07T00:00:00.000Z", metadata: null },
    }
    const writes: Array<{ sql: string; bindings: unknown[] }> = []
    const emit = jest.fn()
    const productModule = {
      listProducts: jest.fn(async (filter: { id?: string; status?: string }) =>
        Object.values(rows).filter((r) => (filter.id ? r.id === filter.id : r.status === filter.status))
      ),
      updateProducts: jest.fn(),
    }
    const db = {
      raw: jest.fn(async (sql: string, bindings: unknown[] = []) => {
        writes.push({ sql, bindings })
        return { rows: [{ id: bindings[1] }] }
      }),
    }
    const map: Record<string, unknown> = {
      [Modules.PRODUCT]: productModule,
      [ContainerRegistrationKeys.PG_CONNECTION]: db,
      [Modules.EVENT_BUS]: { emit },
    }
    await backfill({ container: { resolve: (k: string) => map[k] } } as never)
    expect(productModule.updateProducts).not.toHaveBeenCalled()
    expect(writes).toHaveLength(1)
    expect(writes[0].bindings).toContain("2026-01-05T00:00:00.000Z")
    expect(writes[0].bindings).toContain("a")
    // dating by creation changes nothing a shopper sees, so a deploy must not fire an event per product
    expect(emit).not.toHaveBeenCalled()
  })

  it("keeps going when one product cannot be written, and the deploy does not fail", async () => {
    const rows = ["a", "b"].map((id) => ({ id, status: "published", created_at: "2026-01-05T00:00:00.000Z", metadata: {} }))
    const productModule = {
      listProducts: jest.fn(async (filter: { id?: string }) => (filter.id ? rows.filter((r) => r.id === filter.id) : rows)),
    }
    const db = {
      raw: jest.fn(async (_sql: string, bindings: unknown[] = []) => {
        if (bindings[1] === "a") throw new Error("cannot set path in scalar")
        return { rows: [{ id: bindings[1] }] }
      }),
    }
    const map: Record<string, unknown> = { [Modules.PRODUCT]: productModule, [ContainerRegistrationKeys.PG_CONNECTION]: db }
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
    await expect(backfill({ container: { resolve: (k: string) => map[k] } } as never)).resolves.toBeUndefined()
    expect(db.raw).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("1 product"))
    warn.mockRestore()
  })
})
