import { refreshSearchIndex, resetSchemaStateForTesting } from "../index-build"
import * as catalog from "../catalog"
import searchIndexRefresh from "../../../subscribers/search-index-refresh"
import { catalogSqlFixture } from "./catalog-sql-fixture"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

jest.mock("../catalog", () => {
  const actual = jest.requireActual("../catalog")
  // Observe the fire-and-forget promise while executing the production refresh.
  return { ...actual, refreshCatalogNow: jest.fn(actual.refreshCatalogNow) }
})

jest.setTimeout(60_000)

it("refreshes popularity from payment evidence, never an unpaid native order's copied cart metadata", async () => {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  const refresh = catalog.refreshCatalogNow as jest.Mock
  refresh.mockClear()
  try {
    // Native completion copies buyer-writable cart metadata into the order.
    // An authorized manual payment leaves its collection awaiting capture.
    await fixture.pg.exec(`
      insert into "order" (id, status, version, created_at, metadata) values
        ('native', 'pending', 1, now(), '{"legacy_payment":{"status":"completed"}}');
      insert into order_line_item (id, product_id) values ('line', 'p');
      insert into order_item (order_id, item_id, version, quantity) values ('native', 'line', 1, 9);
      insert into payment_collection (id, status) values ('manual', 'authorized');
      insert into order_payment_collection (order_id, payment_collection_id) values ('native', 'manual');
    `)
    const popularity = async () => {
      // Enter through the production event subscriber and its real container
      // adapter, catalog refresh, source SQL and document upsert. Dispatch only
      // the debounce timer ourselves; the refresh and database execute unchanged.
      let dispatch!: () => void
      const timer = jest.spyOn(global, "setTimeout").mockImplementationOnce((callback) => {
        dispatch = callback as () => void
        return { unref: () => {} } as unknown as NodeJS.Timeout
      })
      try {
        const container = { resolve: (key: string) => {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) return fixture.db
          if (key === Modules.PRICING) return { calculatePrices: fixture.db.calculatePrices }
          throw new Error(`Unexpected dependency: ${key}`)
        } }
        await searchIndexRefresh({ container } as never)
      } finally { timer.mockRestore() }
      dispatch()
      await refresh.mock.results[refresh.mock.results.length - 1].value
      const { rows } = await fixture.pg.query<{ popularity: number }>("select popularity from smart_search_doc where product_id = 'p'")
      return rows[0].popularity
    }
    expect(await popularity()).toBe(0)
    // Even copying every legacy metadata key cannot set the server-owned id.
    await fixture.pg.exec(`update "order" set metadata = metadata || '{"legacy_order_id":"old","legacy_order_number":"42"}'::jsonb`)
    expect(await popularity()).toBe(0)
    await fixture.pg.exec("update payment_collection set status = 'completed' where id = 'manual'")
    expect(await popularity()).toBe(9)
    // Revoking payment evidence must remove those units on the next refresh.
    await fixture.pg.exec("update payment_collection set status = 'authorized' where id = 'manual'")
    expect(await popularity()).toBe(0)
  } finally {
    catalog.resetCatalogForTesting()
    resetSchemaStateForTesting()
    await fixture.close()
  }
})

it.each([
  { custom: "42", legacyId: "old", number: "42", want: 4 },
  { custom: " 42 ", legacyId: "old", number: " 42", want: 4 },
  { custom: "42", legacyId: "old", number: 42, want: 4 },
  { custom: null, legacyId: "old", number: "42", want: 0 },
  { custom: "43", legacyId: "old", number: "42", want: 0 },
  { custom: " ", legacyId: "old", number: " ", want: 0 },
  { custom: "42", legacyId: " ", number: "42", want: 0 },
  { custom: "42", legacyId: null, number: "42", want: 0 },
  { custom: "42", legacyId: 12, number: "42", want: 0 },
  { custom: "42", legacyId: "old", number: null, want: 0 },
])("requires the imported identity during refresh: %j", async ({ custom, legacyId, number, want }) => {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  try {
    await fixture.pg.query(`insert into "order" (id, status, version, created_at, custom_display_id, metadata)
      values ('import', 'pending', 2, now(), $1, $2)`, [custom, JSON.stringify({
      legacy_order_id: legacyId, legacy_order_number: number, legacy_payment: { status: "completed" },
    })])
    await fixture.pg.exec(`
      insert into order_line_item (id, product_id) values ('line', 'p');
      insert into order_item (order_id, item_id, version, quantity) values
        ('import', 'line', 1, 100), ('import', 'line', 2, 4);
    `)
    await refreshSearchIndex(fixture.db)
    const { rows } = await fixture.pg.query<{ popularity: number }>("select popularity from smart_search_doc where product_id = 'p'")
    expect(rows[0].popularity).toBe(want)
  } finally {
    resetSchemaStateForTesting()
    await fixture.close()
  }
})
