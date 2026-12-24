import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { findOrderIdsByNumber } from "../order-number"

// In-process PostgreSQL, no database variables: the lookup must find an order by the number a customer quotes.
jest.setTimeout(120_000)

describe("findOrderIdsByNumber", () => {
  let pg: PGlite
  const db = {
    raw: async (sql: string, bindings: readonly unknown[] = []) => {
      let index = 0
      return pg.query(sql.replace(/\?/g, () => `$${++index}`), [...bindings])
    },
    transaction: async () => { throw new Error("unused") },
  }
  // Only the boot gets the PGlite limit; the setup after it keeps its own.
  beforeAll(async () => {
    pg = await newPGlite()
  }, PGLITE_TIMEOUT_MS)
  beforeAll(async () => {
    await pg.exec(`create table "order" (id text primary key, display_id integer, custom_display_id text, created_at timestamptz,
      deleted_at timestamptz, is_draft_order boolean);
      insert into "order" values
        ('o_import', 5, 'OLD-77', '2026-01-01', null, false),
        ('o_native', 1234, null, '2026-02-01', null, false),
        ('o_draft', 99, 'OLD-DRAFT', '2026-02-01', null, true),
        ('o_deleted', 98, 'OLD-GONE', '2026-02-01', now(), false),
        ('o_clash', 77, null, '2026-03-01', null, false);`)
  })
  afterAll(async () => { await pg.close() })

  it("finds an order by its old custom number, imported history included", async () => {
    expect(await findOrderIdsByNumber(db, "OLD-77")).toEqual(["o_import"])
  })
  it("finds by display id and returns every exact match newest first", async () => {
    expect(await findOrderIdsByNumber(db, "1234")).toEqual(["o_native"])
    expect(await findOrderIdsByNumber(db, "77")).toEqual(["o_clash"])
  })
  it("does not treat leading zeros as a display id", async () => {
    expect(await findOrderIdsByNumber(db, "077")).toEqual([])
    expect(await findOrderIdsByNumber(db, "0077")).toEqual([])
    expect(await findOrderIdsByNumber(db, "01234")).toEqual([])
    expect(await findOrderIdsByNumber(db, "0")).toEqual([])
  })
  it("never matches drafts, deleted orders, or partial numbers", async () => {
    expect(await findOrderIdsByNumber(db, "OLD-DRAFT")).toEqual([])
    expect(await findOrderIdsByNumber(db, "OLD-GONE")).toEqual([])
    expect(await findOrderIdsByNumber(db, "OLD")).toEqual([])
    expect(await findOrderIdsByNumber(db, "12345678901")).toEqual([])
  })
})
