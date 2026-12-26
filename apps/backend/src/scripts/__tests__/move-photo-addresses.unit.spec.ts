import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../lib/__tests__/pglite"
import { Migration20261012082500 } from "../../modules/studio-photo/migrations/Migration20261012082500"
import run, { ADDRESS_PLACES, movePhotoAddresses, moveScriptArgs, parseMoveArgs, type AddressDatabase } from "../move-photo-addresses"

const FROM = "http://localhost:9100/static/"
const TO = "https://media.example.com/"

describe("arguments", () => {
  it("shows by default and writes only with the database's name", () => {
    expect(parseMoveArgs(["--from", FROM, "--to", TO])).toEqual({ from: FROM, to: TO, confirm: false, expectDatabase: undefined })
    expect(parseMoveArgs(["--from", FROM, "--to", TO, "--confirm", "--expect-database", "rl_test"])).toMatchObject({ confirm: true, expectDatabase: "rl_test" })
  })
  it.each([
    [["--to", TO], "from_invalid"],
    [["--from", "http://localhost:9100/static", "--to", TO], "from_invalid"],
    [["--from", `${FROM}a%/`, "--to", TO], "from_invalid"],
    [["--from", FROM], "to_invalid"],
    [["--from", FROM, "--to", "http://media.example.com/"], "to_invalid"],
    [["--from", FROM, "--to", 'https://media.example.com/"/'], "to_invalid"],
    [["--from", TO, "--to", `${TO}legacy/`], "to_inside_from"],
    [["--from", FROM, "--to", TO, "--confirm"], "expect_database_missing"],
    [["--from", FROM, "--from", FROM, "--to", TO], "argument_invalid"],
    [["--from", FROM, "--to", TO, "--force"], "argument_invalid"],
    [["--from", "--to", TO], "argument_invalid"],
  ])("refuses %j", (args, code) => {
    expect(() => parseMoveArgs(args as string[])).toThrow(code)
  })
  it("reads the arguments behind the script path", () => {
    expect(moveScriptArgs([], ["node", "medusa", "exec", "./src/scripts/move-photo-addresses.ts", "--", "--from", FROM])).toEqual(["--from", FROM])
  })
})

describe("on PostgreSQL, with the shop's own rule about cut-outs", () => {
  let pg: PGlite
  let db: AddressDatabase
  const cutout = "17968-studio-1.cutout.webp"
  const note = (address: string) => ({
    version: 2,
    active: { images: { img_1: { cutout_url: `${address}${cutout}`, original_url: `${address}legacy/uploads/a.webp` } },
      thumbnail: { cutout_url: `${address}${cutout}`, original_url: `${address}legacy/uploads/a.webp` } },
    uploads: [{ cutout_url: `${address}${cutout}`, file_id: cutout }],
  })
  const all = async (sql: string) => (await pg.query(sql)).rows as any[]
  const stored = async () => Object.fromEntries(await Promise.all(ADDRESS_PLACES.map(async ({ table, column }) =>
    [`${table}.${column}`, (await all(`select "${column}" as value from "${table}" order by id`)).map((row) => row.value)])))

  beforeAll(async () => {
    pg = await newPGlite()
    await pg.waitReady
    const raw = async (sql: string, bindings: readonly string[] = []) => {
      let n = 0
      const result = await pg.query(sql.replace(/\?/g, () => `$${++n}`), [...bindings])
      return { rows: result.rows as Record<string, unknown>[], rowCount: result.affectedRows ?? 0 }
    }
    db = { raw, transaction: async (fn) => {
      await pg.exec("begin")
      try {
        const out = await fn({ raw })
        await pg.exec("commit")
        return out
      } catch (error) {
        await pg.exec("rollback")
        throw error
      }
    } }
  }, PGLITE_TIMEOUT_MS)
  afterAll(async () => { await pg?.close() }, 60_000)

  beforeEach(async () => {
    await pg.exec("drop schema public cascade; create schema public")
    for (const table of new Set(ADDRESS_PLACES.map((place) => place.table))) {
      const columns = ADDRESS_PLACES.filter((place) => place.table === table).map(({ column, json }) => `"${column}" ${json ? "jsonb" : "text"}`)
      await pg.exec(`create table "${table}" (id text primary key, ${columns.join(", ")}, product_id text, updated_at timestamptz default now(), deleted_at timestamptz)`)
    }
    await pg.exec("create table smart_search_doc (thumbnail text); create table brand (id text, metadata jsonb)")
    const rule: string[] = []
    await Migration20261012082500.prototype.up.call({ addSql: (sql: string) => rule.push(sql) } as never)
    for (const sql of rule) await pg.exec(sql)
    await pg.query("insert into image (id, product_id, url) values ('img_1', 'prod_1', $1), ('img_2', 'prod_2', 'https://old.example.com/b.webp')", [`${FROM}${cutout}`])
    await pg.query("insert into product (id, thumbnail, metadata) values ('prod_1', $1, $2), ('prod_2', 'https://old.example.com/b.webp', $3)", [`${FROM}${cutout}`,
      { product_photo_dimensions: [{ url: `${FROM}${cutout}`, width: 529, height: 689 }] }, { note: `see ${FROM}b.webp` }])
    await pg.query("insert into product_category (id, metadata) values ('cat_1', $1)", [{ hero_image: `${FROM}legacy/uploads/hero.webp` }])
    await pg.query("insert into order_line_item (id, thumbnail) values ('line_1', $1), ('line_2', null)", [`${FROM}legacy/uploads/a.webp`])
    await pg.query("insert into studio_photo_state (id, product_id, data) values ('photo_1', 'prod_1', $1)", [note(FROM)])
    await pg.query("insert into smart_search_doc values ($1)", [`${FROM}${cutout}`])
  })

  const options = { from: FROM, to: TO, confirm: true, expectDatabase: "postgres" }
  const none = Object.fromEntries(ADDRESS_PLACES.map(({ table, column }) => [`${table}.${column}`, 0]))
  const expected = { "image.url": 1, "product.thumbnail": 1, "product.metadata": 1, "product_category.metadata": 1, "order_line_item.thumbnail": 1, "studio_photo_state.data": 1 }

  it("counts without writing", async () => {
    const before = await stored()
    const result = await movePhotoAddresses(db, { from: FROM, to: TO, confirm: false })
    expect(result).toEqual({ moved: 6, places: { ...none, ...expected }, left: {} })
    expect(await stored()).toEqual(before)
  })

  it("moves every address, and still knows the original behind each cut-out", async () => {
    expect(await movePhotoAddresses(db, options)).toEqual({ moved: 6, places: { ...none, ...expected }, left: {} })
    const after = await stored()
    expect(after["image.url"]).toEqual([`${TO}${cutout}`, "https://old.example.com/b.webp"])
    expect(after["product.thumbnail"]).toEqual([`${TO}${cutout}`, "https://old.example.com/b.webp"])
    // A mention inside a sentence is no address; everything else about a product stays as it was.
    expect(after["product.metadata"]).toEqual([{ product_photo_dimensions: [{ url: `${TO}${cutout}`, width: 529, height: 689 }] }, { note: `see ${FROM}b.webp` }])
    expect(after["product_category.metadata"]).toEqual([{ hero_image: `${TO}legacy/uploads/hero.webp` }])
    expect(after["order_line_item.thumbnail"]).toEqual([`${TO}legacy/uploads/a.webp`, null])
    expect(after["studio_photo_state.data"]).toEqual([note(TO)])
    expect(await movePhotoAddresses(db, options)).toMatchObject({ moved: 0 })
    expect(await stored()).toEqual(after)
  })

  it("is needed: with an address changed by hand the database drops its note of the original", async () => {
    await pg.query("update image set url = replace(url, $1, $2)", [FROM, TO])
    await pg.query("update product set thumbnail = replace(thumbnail, $1, $2)", [FROM, TO])
    expect((await stored())["studio_photo_state.data"][0].active).toEqual({ images: {}, thumbnail: null })
  })

  it("refuses another database", async () => {
    const before = await stored()
    expect(await movePhotoAddresses(db, { ...options, expectDatabase: "rapidfire_medusa" })).toMatchObject({ refused: "wrong_database", moved: 0 })
    expect(await stored()).toEqual(before)
  })

  it("changes nothing at all when one step fails", async () => {
    const before = await stored()
    await pg.exec("create function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$; create trigger refuse before update on order_line_item for each row execute function refuse()")
    await expect(movePhotoAddresses(db, options)).rejects.toThrow("refused")
    expect(await stored()).toEqual(before)
  })

  it("changes nothing either when the look for other places fails at the very end", async () => {
    const before = await stored()
    const failing: AddressDatabase = { ...db, transaction: (fn) => db.transaction((trx) => fn({ raw: (sql, bindings) => sql.includes("information_schema") ? Promise.reject(new Error("connection lost")) : trx.raw(sql, bindings) })) }
    await expect(movePhotoAddresses(failing, options)).rejects.toThrow("connection lost")
    expect(await stored()).toEqual(before)
  })

  describe("as a command", () => {
    const moveArgs = ["--from", FROM, "--to", TO]
    const confirmed = [...moveArgs, "--confirm", "--expect-database", "postgres"]
    async function command(args: string[], reindex = jest.fn(async (_input: unknown) => {}), hasSearch = true) {
      const lines: string[] = []
      const log = (line: string) => { lines.push(line) }
      const parts: Record<string, unknown> = { logger: { info: log, warn: log, error: log }, __pg_connection__: db, ...(hasSearch ? { search: { reindex } } : {}) }
      const exitCode = process.exitCode
      await run({ args, container: { resolve: (key: string) => parts[key] } } as never)
      const failed = process.exitCode === 1 && exitCode !== 1
      process.exitCode = exitCode
      return { lines, failed, reindex }
    }

    it("renews Medusa's own product search after a move, in place, and only then", async () => {
      expect((await command(moveArgs)).reindex).not.toHaveBeenCalled()
      const moved = await command(confirmed)
      expect(moved.reindex.mock.calls).toEqual([[{ index: "product", strategy: "in_place" }]])
      expect(moved).toMatchObject({ failed: false, lines: expect.arrayContaining(["6 rows moved."]) })
    })

    it("says nothing about that search when the shop has none", async () => {
      const { lines, failed } = await command(confirmed, undefined, false)
      expect(failed).toBe(false)
      expect(lines.at(-1)).toBe("6 rows moved.")
    })

    it("says that the addresses are moved when only that search fails, and a second run makes up for it", async () => {
      const broken = await command(confirmed, jest.fn(async (_input: unknown) => { throw new Error("no index") }))
      expect(broken.failed).toBe(true)
      expect(broken.lines.at(-1)).toContain("The addresses are moved.")
      const again = await command(confirmed)
      expect(again.failed).toBe(false)
      expect(again.reindex).toHaveBeenCalledTimes(1)
      expect(again.lines).toContain(`No stored address begins with ${FROM}: they were moved before, or --from is mistyped.`)
    })
  })

  it("names other columns that still hold the old address", async () => {
    await pg.query("insert into brand values ('brand_1', $1)", [{ logo: `${FROM}logo.svg` }])
    expect((await movePhotoAddresses(db, options)).left).toEqual({ "brand.metadata": 1 })
  })
})
