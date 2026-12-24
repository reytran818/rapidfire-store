import { demandHitCount } from "../demand"
import { buildQueryTokens, buildSearchSql, termsToTsQuery } from "../query"
import { emptyFilters } from "../types"

const placeholders = (sql: string) => (sql.match(/\?/g) ?? []).length

describe("query tokens and synonyms", () => {
  it("expands synonyms into search terms", () => {
    const [carts] = buildQueryTokens("carts")
    expect(carts.terms).toEqual(expect.arrayContaining(["carts", "vapes", "cartridge"]))
    const [eighth] = buildQueryTokens("eighth")
    expect(eighth.terms).toEqual(expect.arrayContaining(["eighth", "3.5g"]))
    const [zip] = buildQueryTokens("zip")
    expect(zip.terms).toContain("28g")
    const [pre] = buildQueryTokens("pre roll")
    expect(pre.terms).toContain("pre-rolls")
    const edibles = buildQueryTokens("edibles")[0]
    expect(edibles.terms).toEqual(expect.arrayContaining(["edibles", "gummy", "chocolate"]))
  })

  it("marks only the last word as a prefix and skips fuzzy for short words", () => {
    const tokens = buildQueryTokens("blue dre")
    expect(tokens.map((t) => t.prefix)).toEqual([false, true])
    expect(tokens.map((t) => t.fuzzy)).toEqual([null, null])
    expect(buildQueryTokens("wedding")[0].fuzzy).not.toBeNull()
  })

  it("drops stop words and caps the token count", () => {
    expect(buildQueryTokens("the best of the gelato").map((t) => t.tok)).toEqual(["best", "gelato"])
    expect(buildQueryTokens("a b c d e f g h i j k").length).toBeLessThanOrEqual(6)
  })

  it("builds a quoted tsquery with phrases for multi-word terms", () => {
    expect(termsToTsQuery(["vapes", "live-rosin"])).toBe("'vapes' | ('live' <-> 'rosin')")
    expect(termsToTsQuery(["3.5g"])).toBe("'3.5g'")
    expect(termsToTsQuery(["x'; drop table--"])).toBe("('x' <-> 'drop' <-> 'table')")
  })
})

describe("buildSearchSql", () => {
  it("binds every placeholder for an explicitly empty channel scope", () => {
    const built = buildSearchSql({ tokens: [], filters: emptyFilters(), sort: "relevance", limit: 24, salesChannelIds: [] })
    expect(placeholders(built.sql)).toBe(built.bindings.length)
    expect(built.bindings).toContain("{}")
  })

  it("never orders by the legacy on_sale flag, in the default sort or any other", () => {
    for (const sort of ["relevance", "price_asc", "price_desc", "newest", "potency"] as const) {
      const built = buildSearchSql({ tokens: [], filters: emptyFilters(), sort, limit: 24, salesChannelIds: ["sc_1"] })
      const orderBy = built.sql.slice(built.sql.lastIndexOf("order by"))
      expect(orderBy).not.toMatch(/on_sale/)
    }
  })

  it("binds every placeholder (text query with filters)", () => {
    const filters = { ...emptyFilters(), categories: ["flower"], strain_types: ["indica"], price_max: 40, in_stock: true, sizes: ["3.5g"] }
    const built = buildSearchSql({
      tokens: buildQueryTokens("blue dreem"),
      filters,
      sort: "relevance",
      limit: 200,
      salesChannelIds: ["sc_1"],
    })
    expect(placeholders(built.sql)).toBe(built.bindings.length)
    expect(built.sql).toContain("category_handles && ?::text[]")
    expect(built.sql).toContain("v.price <= ?")
    expect(built.sql).toContain("d.sales_channel_ids && ?::text[]")
    expect(built.bindings).toContain("{\"flower\"}")
  })

  it("binds every placeholder (filters only, with exclusion)", () => {
    const built = buildSearchSql({
      tokens: [],
      filters: { ...emptyFilters(), price_min: 5, brands: ["jeeter"] },
      sort: "price_asc",
      limit: 24,
      excludeIds: ["a", "b"],
    })
    expect(placeholders(built.sql)).toBe(built.bindings.length)
    expect(built.sql).toContain("order by facts.in_stock desc, facts.price_from asc")
    expect(built.sql).toContain("<> all(?::text[])")
  })

  it("never puts user text in the SQL string", () => {
    const built = buildSearchSql({
      tokens: buildQueryTokens("'; drop table product; --"),
      filters: emptyFilters(),
      sort: "relevance",
      limit: 10,
    })
    expect(built.sql).not.toMatch(/drop table/i)
    expect(placeholders(built.sql)).toBe(built.bindings.length)
  })
})

describe("demandHitCount", () => {
  it("records zero results as 0 and a clean hit as its count", () => {
    expect(demandHitCount({ total: 0, relaxed: [] }, 2)).toBe(0)
    expect(demandHitCount({ total: 40, relaxed: [] }, 2)).toBe(40)
  })
  it("records a relaxed search as a low-result search, whatever the partial count", () => {
    expect(demandHitCount({ total: 40, relaxed: ["sizes"] }, 2)).toBe(2)
    expect(demandHitCount({ total: 1, relaxed: ["price", "sizes"] }, 2)).toBe(1)
    expect(demandHitCount({ total: 9, relaxed: ["text"] }, 0)).toBe(1)
  })
})
