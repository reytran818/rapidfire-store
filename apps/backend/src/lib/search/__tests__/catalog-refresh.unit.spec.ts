import { getSnapshot, refreshCatalogNow, resetCatalogForTesting } from "../catalog"
import type { Db } from "../db"
import { resetSchemaStateForTesting } from "../index-build"

// A fake database standing in for the table another process keeps writing to.
function fakeDb(table: { fingerprint: string; rows: Array<Record<string, unknown>> }) {
  const seen = { snapshotQueries: 0 }
  const db: Db = {
    transaction: async (work) => work(db),
    raw: async (sql: string) => {
      if (sql.includes("to_regclass")) return { rows: [{ t: "smart_search_doc", b: "smart_search_budget" }] }
      if (sql.includes("string_agg")) return { rows: [{ n: table.rows.length, h: table.fingerprint }] }
      if (sql.includes("select product_id, handle, title, title_norm")) {
        seen.snapshotQueries += 1
        return { rows: table.rows }
      }
      return { rows: [] } // the catalog read, upserts (nothing changed here) and deletes
    },
  }
  return { db, seen }
}

const row = (id: string, title: string) => ({
  product_id: id,
  handle: id,
  title,
  title_norm: title.toLowerCase(),
  thumbnail: null,
  brand: null,
  brand_slugs: [],
  brand_names: [],
  brand_text: "",
  category_handles: ["flower"],
  category_names: ["Flower"],
  subcategory: null,
  tier: null,
  strain_type: null,
  product_type: null,
  product_type_slug: null,
  size_keys: [],
  sales_channel_ids: ["sc_1"],
  price_from: 30,
  in_stock: true,
  thc: null,
})

beforeEach(() => {
  resetCatalogForTesting()
  resetSchemaStateForTesting()
})

describe("snapshot freshness across processes", () => {
  it.each(["cold search", "forced refresh"])("serializes forced refreshes behind a running %s", async (initial) => {
    const table = { fingerprint: "v1", rows: [row("p1", "Alpha")] }
    const { db } = fakeDb(table)
    const releases: Array<() => void> = []
    let reads = 0
    const raw = db.raw
    db.raw = async (sql, bindings) => {
      if (sql.includes("string_agg")) {
        reads += 1
        await new Promise<void>((resolve) => { releases.push(resolve) })
      }
      return raw(sql, bindings)
    }
    const first = initial === "cold search" ? getSnapshot(db) : refreshCatalogNow(db)
    const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
    await flush()
    expect(reads).toBe(1)
    const second = refreshCatalogNow(db)
    const third = refreshCatalogNow(db)
    releases.shift()!()
    await first
    await flush()
    expect(reads).toBe(2)
    releases.shift()!()
    await second
    await flush()
    expect(reads).toBe(3)
    releases.shift()!()
    await third
  })

  it("rebuilds when the table changed even though this process wrote nothing", async () => {
    const table = { fingerprint: "v1", rows: [row("p1", "Alpha")] }
    const { db, seen } = fakeDb(table)
    const t0 = 1_000_000
    const first = await getSnapshot(db, t0)
    expect(first.suggest.map((s) => s.title)).toEqual(["Alpha"])
    expect(seen.snapshotQueries).toBe(1)

    // another PM2 process wrote a new product; this one's refresh finds changed = 0
    table.fingerprint = "v2"
    table.rows = [row("p1", "Alpha"), row("p2", "Bravo")]
    // within the TTL nothing happens
    await getSnapshot(db, t0 + 10_000)
    expect(seen.snapshotQueries).toBe(1)
    // past the TTL the stale snapshot is served and a refresh runs in the background
    expect((await getSnapshot(db, t0 + 61_000)).suggest).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const after = await getSnapshot(db, t0 + 62_000)
    expect(seen.snapshotQueries).toBe(2)
    expect(after.suggest.map((s) => s.title).sort()).toEqual(["Alpha", "Bravo"])
  })

  it("does not rebuild the snapshot when the table is unchanged", async () => {
    const table = { fingerprint: "v1", rows: [row("p1", "Alpha")] }
    const { db, seen } = fakeDb(table)
    const t0 = 1_000_000
    await getSnapshot(db, t0)
    await getSnapshot(db, t0 + 61_000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    await getSnapshot(db, t0 + 62_000)
    expect(seen.snapshotQueries).toBe(1)
  })
})
