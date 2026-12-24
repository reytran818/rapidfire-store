import { resetCatalogForTesting } from "../catalog"
import { refreshSearchIndex, resetSchemaStateForTesting } from "../index-build"
import { loadLimits } from "../rate-limit"
import { smartSearch } from "../smart-search"
import { MemoryStore } from "../store"
import { catalogSqlFixture } from "./catalog-sql-fixture"

jest.setTimeout(60_000)

const NOTE = "Typical for this strain type. Not lab tested."

// Audit 8, finding 5: with offset paging, the AI feelings note is judged over the whole result set of the applied
// feeling filter, so every page of one search carries the same note. Real SQL (PGlite), real index build.
it("every page of one feeling search carries the same AI note, including pages of staff feelings only", async () => {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  resetCatalogForTesting()
  try {
    await fixture.pg.exec(`
      insert into product (id, handle, title, status, created_at) values
        ('s1', 's1', 'Alpha Staff', 'published', '2026-10-03'), ('s2', 's2', 'Beta Staff', 'published', '2026-10-02'),
        ('ai', 'ai', 'Gamma Suggested', 'published', '2026-10-01');
      insert into product_sales_channel (product_id, sales_channel_id) values ('s1', 'sc_a'), ('s2', 'sc_a'), ('ai', 'sc_a');
      insert into strain_profile (id, strain_type, effects, effects_source) values
        ('sp1', 'indica', '{relaxed}', 'staff'), ('sp2', 'indica', '{relaxed}', 'staff'), ('sp3', 'indica', '{relaxed}', 'ai_suggested');
      insert into product_product_strain_strain_profile (product_id, strain_profile_id) values ('s1', 'sp1'), ('s2', 'sp2'), ('ai', 'sp3');
    `)
    await refreshSearchIndex(fixture.db)
    const deps = { db: fixture.db, store: new MemoryStore(), limits: loadLimits({}) }
    const pages: Array<{ ids: string[]; note: boolean }> = []
    for (const offset of [0, 1, 2]) {
      const result = await smartSearch(deps, { q: "relaxed", limit: 1, offset, mode: "smart", ip: "203.0.113.9", salesChannelIds: ["sc_a"] })
      expect(result.filters.feelings).toEqual(["relaxed"])
      expect(result.total).toBe(3)
      pages.push({ ids: result.hits.map((h) => h.id), note: (result.explanation ?? "").includes(NOTE) })
    }
    // Three different products, one per page; the AI-suggested one is on only one of them.
    expect(new Set(pages.flatMap((p) => p.ids)).size).toBe(3)
    expect(pages.map((p) => p.note)).toEqual([true, true, true])
    // A page past the last row keeps the same answer through its count query.
    const past = await smartSearch(deps, { q: "relaxed", limit: 1, offset: 5, mode: "smart", ip: "203.0.113.9", salesChannelIds: ["sc_a"] })
    expect(past.explanation ?? "").toContain(NOTE)
  } finally {
    resetCatalogForTesting()
    await fixture.close()
  }
})

it("a feeling search with only staff feelings never carries the note on any page", async () => {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  resetCatalogForTesting()
  try {
    await fixture.pg.exec(`
      insert into product (id, handle, title, status) values ('s1', 's1', 'Alpha Staff', 'published'), ('s2', 's2', 'Beta Staff', 'published');
      insert into product_sales_channel (product_id, sales_channel_id) values ('s1', 'sc_a'), ('s2', 'sc_a');
      insert into strain_profile (id, strain_type, effects, effects_source) values ('sp1', 'indica', '{relaxed}', 'staff'), ('sp2', 'indica', '{relaxed}', 'staff');
      insert into product_product_strain_strain_profile (product_id, strain_profile_id) values ('s1', 'sp1'), ('s2', 'sp2');
    `)
    await refreshSearchIndex(fixture.db)
    const deps = { db: fixture.db, store: new MemoryStore(), limits: loadLimits({}) }
    for (const offset of [0, 1]) {
      const result = await smartSearch(deps, { q: "relaxed", limit: 1, offset, mode: "smart", ip: "203.0.113.9", salesChannelIds: ["sc_a"] })
      expect(result.filters.feelings).toEqual(["relaxed"])
      expect(result.explanation ?? "").not.toContain("Not lab tested")
    }
  } finally {
    resetCatalogForTesting()
    await fixture.close()
  }
})
