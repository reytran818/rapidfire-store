import { GET as searchRoute } from "../../../api/store/smart-search/route"
import { GET as suggestRoute } from "../../../api/store/smart-search/suggest/route"
import { GET as brandRoute } from "../../../api/store/smart-search/brand-exists/route"
import { brandExists } from "../brand-exists"
import { buildSnapshot, resetCatalogForTesting, setSnapshotForTesting } from "../catalog"
import { buildSearchSql, fuzzyTitles } from "../query"
import { suggest } from "../suggest"
import { fixtureSnapshot, lightRows, searchRow } from "./fixtures"

const db = { raw: jest.fn(async () => ({ rows: [searchRow({ id: "hidden", title: "Hidden" }, [true])] })) }

beforeEach(() => {
  jest.clearAllMocks()
  resetCatalogForTesting()
  setSnapshotForTesting(fixtureSnapshot())
})

it("does not suggest a brand or category carried only by another channel", async () => {
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({
    ...row, sales_channel_ids: row.product_id === "p1" ? ["sc_a"] : ["sc_b"],
  }))))
  const noRows = { raw: async () => ({ rows: [] }) }
  expect((await suggest({ db: noRows }, "jee", ["sc_a"])).brands).toEqual([])
  expect((await suggest({ db: noRows }, "edibles", ["sc_a"])).categories).toEqual([])
  expect((await suggest({ db: noRows }, "pac", ["sc_a"])).brands).toEqual([{ slug: "pacific-stone", name: "Pacific Stone" }])
})
afterEach(() => resetCatalogForTesting())

describe.each([{ channels: undefined }, { channels: [] }])("an unassigned publishable key (%j)", ({ channels }) => {
  it.each([searchRoute, suggestRoute, brandRoute])("rejects the public entry point before reading the catalog", async (route) => {
    const req = {
      query: { q: "wedd", slug: "jeeter" },
      publishable_key_context: { sales_channel_ids: channels },
      scope: { resolve: jest.fn(() => db) },
    }
    const res = { setHeader: jest.fn(), json: jest.fn(), status: jest.fn() }
    res.status.mockReturnValue(res)
    await expect(route(req as any, res as any)).rejects.toThrow(/sales channel/i)
    expect(req.scope.resolve).not.toHaveBeenCalled()
  })

  it("cannot broaden a search query to the full catalog", () => {
    const query = buildSearchSql({ tokens: [], filters: {}, sort: "relevance", limit: 24, salesChannelIds: channels })
    expect(query.sql).toMatch(/where false/)
  })

  it("returns no suggestions, fuzzy titles or brand existence", async () => {
    expect(await suggest({ db }, "wedd", channels)).toMatchObject({ products: [], brands: [], categories: [] })
    expect(await fuzzyTitles(db, "wedng", 6, channels)).toEqual([])
    expect(await brandExists(db, "jeeter", channels)).toBe(false)
    expect(db.raw).not.toHaveBeenCalled()
  })
})
