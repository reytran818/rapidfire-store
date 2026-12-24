import knex from "knex"
import { STAMP_SQL, publishedAtWriter } from "../published-at"

// Runs STAMP_SQL against real Postgres in a temporary schema of the lane database (a table shaped like `product`),
// removed afterwards. Off unless PUBLISHED_AT_DATABASE_TESTS=1 and DATABASE_URL is a loopback rl_ database.
//   PUBLISHED_AT_DATABASE_TESTS=1 TEST_TYPE=integration:modules npx jest --testMatch '**/published-at.database.spec.ts'
const url = process.env.DATABASE_URL ?? ""
const enabled = process.env.PUBLISHED_AT_DATABASE_TESTS === "1" && /^postgres(ql)?:\/\/[^@]*@?127\.0\.0\.1(:5432)?\/rl_[a-z0-9_]+$/.test(url)
const suite = enabled ? describe : describe.skip
const schema = `published_at_test_${process.pid}`
let db: ReturnType<typeof knex>

const get = async (id: string) => (await db.raw("select metadata, status from product where id = ?", [id])).rows[0]

suite("STAMP_SQL against Postgres", () => {
  beforeAll(async () => {
    db = knex({
      client: "pg",
      connection: url,
      pool: { min: 1, max: 1, afterCreate: (c: any, done: any) => c.query(`set search_path to "${schema}"`, (e: Error | null) => done(e, c)) },
    })
    await db.raw(`create schema "${schema}"`)
    await db.raw(`create table product (id text primary key, status text not null, metadata jsonb, deleted_at timestamptz)`)
    await db("product").insert([
      { id: "null_md", status: "published", metadata: null },
      { id: "keep", status: "published", metadata: { legacy_id: "x", other: { a: 1 } } },
      { id: "dated", status: "published", metadata: { published_at: "2026-01-01T00:00:00.000Z" } },
      { id: "draft", status: "draft", metadata: null },
      { id: "deleted", status: "published", metadata: null, deleted_at: new Date() },
    ])
    await db.raw(`insert into product (id, status, metadata) values ('json_null', 'published', 'null'::jsonb), ('scalar', 'published', '"text"'::jsonb), ('array', 'published', '[1]'::jsonb)`)
  })
  afterAll(async () => {
    if (!db) return
    await db.raw(`drop schema if exists "${schema}" cascade`)
    await db.destroy()
  })

  const write = () => publishedAtWriter(db)
  const ISO = "2026-03-01T00:00:00.000Z"

  it("binds a null expected date and stamps, even with SQL NULL metadata", async () => {
    expect(await write()("null_md", null, ISO)).toBe(true)
    expect((await get("null_md")).metadata).toEqual({ published_at: ISO })
  })

  it("keeps every other key", async () => {
    expect(await write()("keep", null, ISO)).toBe(true)
    expect((await get("keep")).metadata).toEqual({ legacy_id: "x", other: { a: 1 }, published_at: ISO })
  })

  it("does not write when the stored date is not the expected one", async () => {
    expect(await write()("dated", null, ISO)).toBe(false)
    expect(await write()("dated", "2025-01-01T00:00:00.000Z", ISO)).toBe(false)
    expect((await get("dated")).metadata).toEqual({ published_at: "2026-01-01T00:00:00.000Z" })
    expect(await write()("dated", "2026-01-01T00:00:00.000Z", ISO)).toBe(true)
  })

  it("does not write to a draft or a deleted product", async () => {
    expect(await write()("draft", null, ISO)).toBe(false)
    expect(await write()("deleted", null, ISO)).toBe(false)
    expect((await get("draft")).metadata).toBeNull()
  })

  it.each(["json_null", "scalar", "array"])("does not raise on %s metadata and replaces it with the date", async (id) => {
    expect(await write()(id, null, ISO)).toBe(true)
    expect((await get(id)).metadata).toEqual({ published_at: ISO })
  })

  it("the SQL has no bare question mark outside its three placeholders", () => {
    expect((STAMP_SQL.match(/\?/g) ?? []).length).toBe(3)
  })
})
