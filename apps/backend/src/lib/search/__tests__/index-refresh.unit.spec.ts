import type { Db } from "../db"
import type * as Catalog from "../catalog"

function independentCatalog(): typeof Catalog {
  let catalog!: typeof Catalog
  jest.isolateModules(() => { catalog = require("../catalog") })
  return catalog
}

const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve() }

// Two connections share a database lock and table, but have separate catalog module state.
function sharedDatabase() {
  let products = [{ id: "p1", handle: "alpha", title: "Alpha", price_from: 40, in_stock: true }]
  const docs = new Map<string, Record<string, any>>()
  let lockTail = Promise.resolve()
  let releaseRead: (() => void) | null = null
  let pauseRead = false
  let reads = 0
  const connection = () => {
    const raw: Db["raw"] = async (sql, bindings = []) => {
      if (sql.includes("to_regclass")) return { rows: [{ t: "smart_search_doc", b: "smart_search_budget" }] }
      if (sql.includes("from product p")) {
        reads += 1
        const rows = products.map((p) => ({ ...p }))
        if (pauseRead) {
          pauseRead = false
          await new Promise<void>((resolve) => { releaseRead = resolve })
        }
        return { rows }
      }
      if (sql.includes("insert into")) {
        const rows = JSON.parse(String(bindings[0])) as Array<Record<string, any>>
        for (const doc of rows) docs.set(doc.product_id, doc)
        return { rows }
      }
      if (sql.includes("delete from")) {
        const keep = new Set(Array.from(String(bindings[0]).matchAll(/"([^"]+)"/g), (match) => match[1]))
        for (const id of docs.keys()) if (!keep.has(id)) docs.delete(id)
        return { rows: [] }
      }
      if (sql.includes("string_agg")) return { rows: [{ n: docs.size, h: JSON.stringify([...docs.values()]) }] }
      return { rows: [...docs.values()] }
    }
    return {
      raw,
      transaction: async <T>(work: (tx: Db) => Promise<T>): Promise<T> => {
        let unlock: (() => void) | undefined
        try {
          return await work({ raw: async (sql, bindings) => {
            if (sql.includes("pg_advisory_xact_lock")) {
              const previous = lockTail
              lockTail = new Promise<void>((resolve) => { unlock = resolve })
              await previous
              return { rows: [] }
            }
            return raw(sql, bindings)
          } })
        } finally {
          unlock?.()
        }
      },
    }
  }
  return {
    connection, docs,
    pause: () => { pauseRead = true },
    release: () => { releaseRead!() },
    get reads() { return reads },
    change: (unpublish: boolean) => { products = unpublish ? [] : [{ id: "p1", handle: "alpha", title: "Alpha", price_from: 20, in_stock: false }] },
  }
}

it.each(["unpublish", "price and stock"])("prevents a stale process from undoing a newer %s refresh", async (change) => {
  const a = independentCatalog()
  const b = independentCatalog()
  const shared = sharedDatabase()
  shared.pause()
  const first = a.refreshCatalogNow(shared.connection())
  await flush()
  expect(shared.reads).toBe(1)
  shared.change(change === "unpublish")
  const second = b.refreshCatalogNow(shared.connection())
  await flush()
  shared.release()
  await Promise.all([first, second])
  if (change === "unpublish") expect([...shared.docs.keys()]).toEqual([])
  else expect(shared.docs.get("p1")).toMatchObject({ price_from: 20, in_stock: false })
})

it("holds the shared lock for cold, boot, event and TTL refreshes across independent states", async () => {
  const a = independentCatalog()
  const b = independentCatalog()
  const shared = sharedDatabase()
  const dbA = shared.connection()
  const dbB = shared.connection()
  await b.getSnapshot(dbB, 1)
  shared.pause()
  const cold = a.getSnapshot(dbA)
  await flush()
  const before = shared.reads
  const event = b.refreshCatalogNow(dbB)
  await flush()
  expect(shared.reads).toBe(before)
  shared.release()
  await Promise.all([cold, event])
  shared.pause()
  const boot = a.warmCatalog(dbA)
  await flush()
  const beforeTtl = shared.reads
  await b.getSnapshot(dbB, Date.now() + 61_000)
  await flush()
  expect(shared.reads).toBe(beforeTtl)
  shared.release()
  await boot
  await flush()
  expect(shared.reads).toBe(beforeTtl + 1)
})
