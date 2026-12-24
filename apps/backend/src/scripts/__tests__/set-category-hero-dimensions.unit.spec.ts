import { createHash } from "crypto"
import knex from "knex"
import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../lib/__tests__/pglite"
import {
  DIMENSIONS_KEY, knexDimensionsDatabase, urlDigest, dimensionsFailureMessage, dimensionsScriptArgs, parseDimensionsArgs, planDimensions, runDimensions, validSize,
  type DimensionsCategory, type DimensionsDatabase, type DimensionsRecord,
} from "../set-category-hero-dimensions"

const URL_ = "https://images.example.com/demo-api/images/flower-wide.webp"
const base = ["--category", "pcat_01ABC", "--url", URL_, "--expect-database", "rl_test"]
// The picture's bytes and the digest the operator vouches for (review round 3, finding 5).
const BYTES = new TextEncoder().encode("synthetic picture bytes")
const DIGEST = createHash("sha256").update(BYTES).digest("hex")
const F = ["--file", "f", "--sha256", DIGEST]

function fakeDb(category: DimensionsCategory | null, opts: { db?: string; rows?: number; failWrite?: boolean } = {}) {
  const writes: Array<{ id: string; url: string; record: DimensionsRecord | null }> = []
  const db: DimensionsDatabase = {
    currentDatabase: async () => opts.db ?? "rl_test",
    transaction: async (fn) => fn({
      lock: async () => category,
      write: async (id, url, record) => {
        if (opts.failWrite) throw new Error("boom with a secret value")
        writes.push({ id, url, record })
        return opts.rows ?? 1
      },
    }),
  }
  return { db, writes }
}
const cat = (metadata: Record<string, unknown>): DimensionsCategory => ({ id: "pcat_01ABC", deleted_at: null, metadata })

describe("arguments", () => {
  it("parses a set run and a remove run", () => {
    expect(parseDimensionsArgs([...base, "--file", "/tmp/x.webp", "--sha256", DIGEST])).toEqual({ mode: "set", category: "pcat_01ABC", url: URL_, expectDatabase: "rl_test", confirm: false, file: "/tmp/x.webp", sha256: DIGEST })
    expect(parseDimensionsArgs([...base, "--remove", "--confirm"])).toMatchObject({ mode: "remove", confirm: true })
  })
  it.each([
    [["--url", URL_, "--expect-database", "x", "--file", "f"], "category_invalid"],
    [["--category", "pcat_1", "--url", "/static/x.webp", "--expect-database", "x", "--file", "f"], "url_invalid"],
    [["--category", "pcat_1", "--url", URL_, "--file", "f"], "expect_database_missing"],
    [[...base], "file_missing"],
    [[...base, "--remove", "--file", "f"], "argument_invalid"],
    [[...base, "--file", "a", "--file", "b"], "argument_invalid"],
    [[...base, "--file", "a", "--width", "2400"], "argument_invalid"],
    [[...base, "--file", "a"], "sha256_missing"],
    [[...base, "--file", "a", "--sha256", "abc"], "sha256_invalid"],
    [[...base, "--remove", "--sha256", "a".repeat(64)], "argument_invalid"],
    [["--category", "pcat_1", "--url", `https://demo.example.com/demo-api/images/${"b".repeat(64)}.webp`, "--expect-database", "x",
      "--file", "f", "--sha256", "a".repeat(64)], "sha256_url_mismatch"],
  ])("refuses %j", (args, code) => {
    expect(() => parseDimensionsArgs(args as string[])).toThrow(code)
  })
  it("reads arguments after the script path from argv", () => {
    expect(dimensionsScriptArgs([], ["node", "medusa", "exec", "./src/scripts/set-category-hero-dimensions.ts", "--", "--confirm"])).toEqual(["--confirm"])
  })
})

it("accepts only the storefront's own shapes", () => {
  expect(validSize(2400, 1000)).toEqual({ width: 2400, height: 1000 })
  expect(validSize(1000, 1000)).toEqual({ width: 1000, height: 1000 })
  for (const [w, h] of [[1000, 2000], [4001, 1000], [0, 10], [10001, 10000], [2400.5, 1000], ["2400", 1000]]) expect(validSize(w, h)).toBeNull()
})

describe("plan", () => {
  const set = parseDimensionsArgs([...base, ...F])
  it("refuses unless the current hero equals --url exactly", () => {
    expect(planDimensions(cat({ hero_image: URL_ + "?v=2" }), set, { width: 2400, height: 1000 })).toEqual({ outcome: "refused", reason: "hero_url_mismatch" })
    expect(planDimensions(null, set, { width: 2400, height: 1000 })).toEqual({ outcome: "refused", reason: "category_not_found" })
    expect(planDimensions({ ...cat({ hero_image: URL_ }), deleted_at: "2026-12-01" }, set, { width: 2400, height: 1000 }).outcome).toBe("refused")
  })
  it("is idempotent: the same record again is unchanged", () => {
    const record = { url: URL_, width: 2400, height: 1000 }
    expect(planDimensions(cat({ hero_image: URL_, [DIMENSIONS_KEY]: record }), set, { width: 2400, height: 1000 }).outcome).toBe("unchanged")
    expect(planDimensions(cat({ hero_image: URL_, [DIMENSIONS_KEY]: { ...record, width: 2000 } }), set, { width: 2400, height: 1000 }))
      .toEqual({ outcome: "write", record })
  })
})

describe("run", () => {
  const readWide = async () => ({ bytes: BYTES, width: 2400, height: 1000 })
  it("writes nothing without --confirm and prints the id only", async () => {
    const { db, writes } = fakeDb(cat({ hero_image: URL_ }))
    const lines: string[] = []
    const result = await runDimensions(db, parseDimensionsArgs([...base, ...F]), readWide, (l) => lines.push(l))
    expect(writes).toEqual([])
    expect(result).toEqual({ refused: null, outcome: "write", committed: false })
    expect(lines).toEqual(["category pcat_01ABC: would_set 2400x1000"])
    expect(lines.join()).not.toContain("example.com")
  })
  it("writes the record read from the bytes, compare-and-set on the hero url", async () => {
    const { db, writes } = fakeDb(cat({ hero_image: URL_ }))
    const result = await runDimensions(db, parseDimensionsArgs([...base, ...F, "--confirm"]), readWide, () => {})
    expect(result.committed).toBe(true)
    expect(writes).toEqual([{ id: "pcat_01ABC", url: URL_, record: { url: URL_, width: 2400, height: 1000 } }])
  })
  it("refuses another database, an unreadable file and a picture of the wrong shape before any transaction", async () => {
    const { db, writes } = fakeDb(cat({ hero_image: URL_ }), { db: "rapidfire_medusa" })
    expect((await runDimensions(db, parseDimensionsArgs([...base, ...F, "--confirm"]), readWide, () => {})).refused).toBe("database_mismatch")
    const ok = fakeDb(cat({ hero_image: URL_ }))
    expect((await runDimensions(ok.db, parseDimensionsArgs([...base, ...F, "--confirm"]), async () => { throw new Error("x") }, () => {})).refused).toBe("file_unreadable")
    expect((await runDimensions(ok.db, parseDimensionsArgs([...base, ...F, "--confirm"]), async () => ({ bytes: BYTES, width: 800, height: 1200 }), () => {})).refused).toBe("size_invalid")
    expect([...writes, ...ok.writes]).toEqual([])
  })
  it("treats a lost compare-and-set as a conflict and a failed write without quoting its error", async () => {
    const lost = fakeDb(cat({ hero_image: URL_ }), { rows: 0 })
    await expect(runDimensions(lost.db, parseDimensionsArgs([...base, ...F, "--confirm"]), readWide, () => {})).rejects.toThrow("write_conflict")
    const failing = fakeDb(cat({ hero_image: URL_ }), { failWrite: true })
    const error = await runDimensions(failing.db, parseDimensionsArgs([...base, ...F, "--confirm"]), readWide, () => {}).catch((e) => e)
    expect(dimensionsFailureMessage(error)).toBe("write_failed: the transaction was rolled back, nothing was changed")
  })
  it("removes the record, and a second removal is unchanged", async () => {
    const withRecord = fakeDb(cat({ hero_image: URL_, [DIMENSIONS_KEY]: { url: URL_, width: 2400, height: 1000 } }))
    const remove = parseDimensionsArgs([...base, "--remove", "--confirm"])
    expect((await runDimensions(withRecord.db, remove, readWide, () => {})).committed).toBe(true)
    expect(withRecord.writes).toEqual([{ id: "pcat_01ABC", url: URL_, record: null }])
    const without = fakeDb(cat({ hero_image: URL_ }))
    expect((await runDimensions(without.db, remove, readWide, () => {})).outcome).toBe("unchanged")
    expect(without.writes).toEqual([])
  })
})

it("refuses a local file whose bytes are not the picture the operator vouched for, before any transaction", async () => {
  const { db, writes } = fakeDb(cat({ hero_image: URL_ }))
  const other = async () => ({ bytes: new TextEncoder().encode("another picture"), width: 2400, height: 1000 })
  const lines: string[] = []
  const result = await runDimensions(db, parseDimensionsArgs([...base, ...F, "--confirm"]), other, (l) => lines.push(l))
  expect(result.refused).toBe("file_digest_mismatch")
  expect(writes).toEqual([])
  expect(lines).toEqual(["refused: file_digest_mismatch, nothing was changed"])
})

it("reads a digest only from a URL that names one, and accepts the same digest in any case", () => {
  const hex = "c".repeat(64)
  expect(urlDigest(`https://demo.example.com/demo-api/images/${hex}.webp`)).toBe(hex)
  expect(urlDigest(URL_)).toBeNull()
  expect(urlDigest("not a url")).toBeNull()
  expect(parseDimensionsArgs(["--category", "pcat_1", "--url", `https://demo.example.com/demo-api/images/${DIGEST}.webp`,
    "--expect-database", "x", "--file", "f", "--sha256", DIGEST.toUpperCase()])).toMatchObject({ sha256: DIGEST })
})

// The real SQL of knexDimensionsDatabase (row lock, jsonb merge, compare-and-set, key removal) against an in-process
// PostgreSQL (PGlite), the repo's pattern for SQL in unit tests (lib/search/__tests__/catalog-sql-fixture.ts): the knex
// query builder and raw statements run through PGlite; begin/commit/rollback are real.
describe("knexDimensionsDatabase against PostgreSQL", () => {
  let pg: PGlite
  beforeAll(async () => {
    pg = await newPGlite()
    await pg.waitReady
  }, PGLITE_TIMEOUT_MS)
  afterAll(async () => { await pg?.close() }, 60_000)

  it("sets, keeps, refuses a stale url and removes the key, touching no other metadata", async () => {
    const raw = async (sql: string, bindings: unknown[] = []) => {
      let n = 0
      const result = await pg.query(sql.replace(/\?/g, () => `$${++n}`), [...bindings])
      return { rows: result.rows as Record<string, unknown>[], rowCount: result.affectedRows ?? 0 }
    }
    const builder = knex({ client: "pg" })
    builder.client.runner = ((query: any) => ({ run: async () => {
      const statement = query.toSQL()
      return (await raw(statement.sql, statement.bindings)).rows
    } })) as any
    const trx = Object.assign((table: string) => builder(table), { raw })
    const k = {
      raw,
      transaction: async (fn: (t: typeof trx) => Promise<unknown>) => {
        await pg.exec("begin")
        try {
          const out = await fn(trx)
          await pg.exec("commit")
          return out
        } catch (error) {
          await pg.exec("rollback")
          throw error
        }
      },
    }
    try {
      await pg.exec("create table product_category (id text primary key, deleted_at timestamptz, metadata jsonb)")
      await pg.query("insert into product_category values ($1, null, $2)", ["pcat_01ABC", JSON.stringify({ hero_image: URL_, highlight: "Wide" })])
      const db = knexDimensionsDatabase(k as any)
      const current = await db.currentDatabase()
      const args = ["--category", "pcat_01ABC", "--url", URL_, "--expect-database", current, ...F, "--confirm"]
      const meta = async () => (await pg.query<{ metadata: Record<string, unknown> }>("select metadata from product_category")).rows[0].metadata
      const read = async () => ({ bytes: BYTES, width: 2400, height: 1000 })
      expect((await runDimensions(db, parseDimensionsArgs(args), read, () => {})).committed).toBe(true)
      expect(await meta()).toEqual({ hero_image: URL_, highlight: "Wide", [DIMENSIONS_KEY]: { url: URL_, width: 2400, height: 1000 } })
      expect((await runDimensions(db, parseDimensionsArgs(args), read, () => {})).outcome).toBe("unchanged")
      // The write is itself a compare-and-set: a hero that differs from the url updates no row.
      expect(await db.transaction((tx) => tx.write("pcat_01ABC", "https://images.example.com/other.webp", null))).toBe(0)
      // The picture changed under the operator: refused, nothing written.
      await pg.query(`update product_category set metadata = jsonb_set(metadata, '{hero_image}', '"https://images.example.com/new.webp"')`)
      expect((await runDimensions(db, parseDimensionsArgs(args), read, () => {})).refused).toBe("hero_url_mismatch")
      await pg.query("update product_category set metadata = jsonb_set(metadata, '{hero_image}', $1::jsonb)", [JSON.stringify(URL_)])
      const remove = ["--category", "pcat_01ABC", "--url", URL_, "--expect-database", current, "--remove", "--confirm"]
      expect((await runDimensions(db, parseDimensionsArgs(remove), read, () => {})).committed).toBe(true)
      expect(await meta()).toEqual({ hero_image: URL_, highlight: "Wide" })
    } finally {
      await builder.destroy()
    }
  }, PGLITE_TIMEOUT_MS)
})
