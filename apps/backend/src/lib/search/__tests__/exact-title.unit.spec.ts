import { MemoryRateLimitStore } from "../../rate-limit/memory-store"
import { setAnthropicForTesting } from "../../ai/client"
import { resetAiStateForTesting } from "../ai-parse"
import { buildSnapshot, resetCatalogForTesting, setSnapshotForTesting } from "../catalog"
import type { Db } from "../db"
import { loadLimits } from "../rate-limit"
import { MemoryStore } from "../store"
import { EXACT_NAME_FILTER_TREATMENT, filtersHideNamedProduct, smartSearch, type SearchParams } from "../smart-search"
import { parseRules } from "../rules"
import { emptyFilters } from "../types"
import { lightRows, PRODUCTS, searchRow } from "./fixtures"
import { exactTitleKey, foldField, tokenize } from "../normalize"
import { buildQueryTokens } from "../query"

// QA 2026-12-08: "candy confessions" said "No exact match" and listed edibles, because "candy" is an edibles word.
// The product is flower. A query that IS a product's name must find that product first.

const CANDY = {
  id: "p-cc",
  title: "Candy Confessions",
  brand: "Example Farms",
  brandSlug: "example-farms",
  category: "flower",
  categoryName: "Flower",
  strain: "hybrid",
  price: 40,
} as (typeof PRODUCTS)[number]

function fakeDb() {
  const calls: string[] = []
  const db: Db = {
    raw: async (sql) => {
      calls.push(sql)
      return { rows: [searchRow({ title: "Candy Confessions", id: "p-cc", price: 40 }, [true, true], { total_n: 1 })] }
    },
  }
  return { db, calls }
}

const base: SearchParams = { q: "", limit: 24, mode: "auto", ip: "203.0.113.5" }

beforeEach(() => {
  delete process.env.ANTHROPIC_API_KEY
  resetAiStateForTesting()
  resetCatalogForTesting()
  setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, CANDY])))
})
afterEach(() => {
  setAnthropicForTesting(null)
  setSnapshotForTesting(null)
})

const deps = (db: Db) => ({ db, store: new MemoryStore(), rateLimitStore: new MemoryRateLimitStore(), limits: loadLimits({}) })

it.each(["candy confessions", "Candy Confessions", "candy confessions "])("treats the exact product name %p as a name search", async (q) => {
  const { db } = fakeDb()
  for (const mode of ["auto", "smart"] as const) {
    const r = await smartSearch(deps(db), { ...base, q, mode })
    expect(r.mode_used).toBe("instant")
    expect(r.filters.categories).toEqual([])
    expect(r.explanation).toBeNull()
    expect(r.hits[0]?.title).toBe("Candy Confessions")
  }
})

it("still reads a filter word that is not a product name as a filter", async () => {
  const { db } = fakeDb()
  const r = await smartSearch(deps(db), { ...base, q: "candy under $20" })
  expect(r.mode_used).toBe("smart")
  expect(r.filters.categories).toContain("edibles")
})

it("ignores a product the requested sales channels cannot see", async () => {
  const { db } = fakeDb()
  const r = await smartSearch(deps(db), { ...base, q: "candy confessions", salesChannelIds: ["sc_other"] })
  expect(r.mode_used).toBe("smart")
})

it("keeps the smart answer when the filter words agree with the named product", async () => {
  const { db } = fakeDb()
  setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, { ...CANDY, id: "p-pv", title: "Plain Value Flower" }])))
  const r = await smartSearch(deps(db), { ...base, q: "plain value flower" })
  expect(r.mode_used).toBe("smart")
  expect(r.filters.categories).toEqual(["flower"])
})

// Review round 1, finding 4: the query and the title must be folded the same way. The query side glues "3.5 g" into
// "3.5g" and drops apostrophes; a title kept as "candy 3.5 g" never compared equal.
it.each([
  ["Candy 3.5 g", "candy 3.5 g"],
  ["Candy 3.5 g", "Candy 3.5g"],
  ["Candy 3.5g", "candy 3.5 g"],
  ["98' Octane Candy", "98' octane candy"],
  ["98' Octane Candy", "98 octane candy"],
  ["98’ Octane Candy", "98' Octane Candy"],
])("folds the title %p and the query %p the same way", async (title, q) => {
  setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, { ...CANDY, id: "p-sp", title }])))
  const { db } = fakeDb()
  const r = await smartSearch(deps(db), { ...base, q })
  expect(r.mode_used).toBe("instant")
  expect(r.filters.categories).toEqual([])
})

// Review round 2, finding 3: the rescue sends the exact name to the instant layer, and the ranking there must use the
// SAME exact-title key, or a longer title that merely starts with the glued query ("Candy 3.5g Extra") outranks the
// product asked for ("Candy 3.5 g"). The fake database answers from the query's own tokens, never a fixed product.
describe("exact-title ranking agrees with the rescue predicate", () => {
  const REQUESTED = { ...CANDY, id: "p-req", title: "Candy 3.5 g" }
  const COMPETING = { ...CANDY, id: "p-extra", title: "Candy 3.5g Extra", price: 35 }
  const UNRELATED = { ...CANDY, id: "p-other", title: "Plain Value Flower" }
  const CATALOG = [COMPETING, UNRELATED, REQUESTED]

  /** Rows for the products whose words cover a query token, in catalog order (competing first). */
  function tokenDb(q: string): Db {
    const tokens = buildQueryTokens(q)
    return {
      raw: async () => {
        const rows = CATALOG.flatMap((p) => {
          const words = tokenize(exactTitleKey(p.title))
          const match = tokens.map((t) => words.some((w) => w === t.tok || w.startsWith(t.tok)))
          return match.some(Boolean) ? [// title_norm as the index builder stores it (index-build.ts: foldField(title)), not the fixture fold
            searchRow({ title: p.title, id: p.id, price: p.price }, match, { total_n: 2, title_norm: foldField(p.title) })] : []
        })
        return { rows }
      },
    }
  }

  beforeEach(() => setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, ...CATALOG]))))

  it.each(["Candy 3.5 g", "candy 3.5g", "CANDY 3.5 G"])("puts the requested product first for %p", async (q) => {
    for (const mode of ["auto", "smart"] as const) {
      const r = await smartSearch(deps(tokenDb(q)), { ...base, q, mode })
      expect(r.mode_used).toBe("instant")
      expect(r.hits.map((h) => h.id)).toEqual(["p-req", "p-extra"])
    }
  })

  it("returns the requested product alone with limit=1", async () => {
    const r = await smartSearch(deps(tokenDb("Candy 3.5 g")), { ...base, q: "Candy 3.5 g", limit: 1 })
    expect(r.hits).toHaveLength(1)
    expect(r.hits[0].id).toBe("p-req")
    expect(r.hits[0].title).toBe("Candy 3.5 g")
  })

  it("still ranks the longer title first when the shopper typed it in full", async () => {
    const r = await smartSearch(deps(tokenDb("candy 3.5g extra")), { ...base, q: "candy 3.5g extra", mode: "instant" })
    expect(r.hits[0].id).toBe("p-extra")
  })
})

// Round-9 audit, catalog finding 1: the rescue judged only category and brand filters. A strain, tier, subcategory,
// product line or size word in a product's own title hid the named product while another hit kept the page "good".
describe("every filter the rules read can trigger the exact-name rescue", () => {
  const cases: Array<[string, (typeof PRODUCTS)[number], string]> = [
    ["strain type", { ...CANDY, id: "p-ss", title: "Sativa Sunrise", strain: "hybrid" }, "sativa sunrise"],
    ["tier", { ...CANDY, id: "p-tier", title: "Solventless Sunrise", tier: "aa" }, "solventless sunrise"],
    ["size", { ...CANDY, id: "p-size", title: "Sunrise 28g", sizes: ["3.5g"] }, "sunrise 28g"],
    ["subcategory", { ...CANDY, id: "p-sub", title: "Chocolate Sunrise", category: "edibles", categoryName: "Edibles", subcategory: "gummy" }, "chocolate sunrise"],
  ]

  it.each(cases)("rescues a name whose %s word the product does not carry", async (_kind, product, q) => {
    setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, product])))
    const { db } = fakeDb()
    for (const mode of ["auto", "smart"] as const) {
      const r = await smartSearch(deps(db), { ...base, q, mode })
      expect(r.mode_used).toBe("instant")
    }
  })

  it("rescues a name whose product-line filter the product does not carry", () => {
    const snapshot = buildSnapshot(lightRows([...PRODUCTS, { ...CANDY, id: "p-line", title: "Baby Jeeter Sunrise" }]))
    expect(filtersHideNamedProduct(snapshot, "Baby Jeeter Sunrise", { product_types: ["baby-jeeter"] })).toBe(true)
    expect(filtersHideNamedProduct(snapshot, "Baby Jeeter Sunrise", { product_types: [] })).toBe(false)
  })

  it("keeps the smart answer when the strain word agrees with the named product", async () => {
    setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, { ...CANDY, id: "p-ss", title: "Sativa Sunrise", strain: "sativa" }])))
    const { db } = fakeDb()
    const r = await smartSearch(deps(db), { ...base, q: "sativa sunrise" })
    expect(r.mode_used).toBe("smart")
    expect(r.filters.strain_types).toEqual(["sativa"])
  })

  it("judges each filter kind against the snapshot facts", () => {
    const snapshot = buildSnapshot(lightRows(PRODUCTS))
    // p8 OG Kush: flower, indica, tier aa, sizes 3.5g and 28g, no subcategory or product line.
    expect(filtersHideNamedProduct(snapshot, "OG Kush", { strain_types: ["indica"], tiers: ["aa"], sizes: ["28g"] })).toBe(false)
    expect(filtersHideNamedProduct(snapshot, "OG Kush", { strain_types: ["sativa"] })).toBe(true)
    expect(filtersHideNamedProduct(snapshot, "OG Kush", { tiers: ["aaa"] })).toBe(true)
    expect(filtersHideNamedProduct(snapshot, "OG Kush", { sizes: ["7g"] })).toBe(true)
    expect(filtersHideNamedProduct(snapshot, "OG Kush", { subcategories: ["gummy"] })).toBe(true)
  })
})

// Review of fix-audit9-catalog-b: feeling, price and in-stock filters were not judged. A feeling synonym in a title
// ("Chill Gummies") added `feelings: ["relaxed"]`, the SQL dropped the named product, and another hit kept the page.
describe("feeling, price and in-stock filters", () => {
  const CHILL = { ...CANDY, id: "p-chill", title: "Chill Gummies", category: "edibles", categoryName: "Edibles", subcategory: "gummy" }
  const RELAXED = { ...CANDY, id: "p-rel", title: "Calm Cartridge", category: "vapes", categoryName: "Vapes", subcategory: "cartridge", feelings: ["relaxed"] }

  it("rescues a name whose feeling word the product does not carry", async () => {
    setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, CHILL, RELAXED])))
    // The query really reads a feeling filter (otherwise this case would prove nothing).
    expect(parseRules("chill gummies", buildSnapshot(lightRows([...PRODUCTS, CHILL, RELAXED])).vocab).filters.feelings).toEqual(["relaxed"])
    const { db } = fakeDb()
    for (const mode of ["auto", "smart"] as const) {
      const r = await smartSearch(deps(db), { ...base, q: "chill gummies", mode })
      expect(r.mode_used).toBe("instant")
    }
  })

  it("keeps the smart answer when the named product carries the feeling", async () => {
    setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, { ...CHILL, feelings: ["relaxed"] }, RELAXED])))
    const { db } = fakeDb()
    const r = await smartSearch(deps(db), { ...base, q: "chill gummies" })
    expect(r.mode_used).toBe("smart")
    expect(r.filters.feelings).toEqual(["relaxed"])
  })

  it("judges feelings against the snapshot facts", () => {
    const snapshot = buildSnapshot(lightRows([...PRODUCTS, RELAXED]))
    expect(filtersHideNamedProduct(snapshot, "Calm Cartridge", { feelings: ["relaxed"] })).toBe(false)
    expect(filtersHideNamedProduct(snapshot, "Calm Cartridge", { feelings: ["sleepy"] })).toBe(true)
  })

  it.each([
    ["price_min", { price_min: 10 }],
    ["price_max", { price_max: 100 }],
    ["in_stock", { in_stock: true }],
  ])("treats a %s filter as possibly hiding the named product", (_key, filters) => {
    const snapshot = buildSnapshot(lightRows(PRODUCTS))
    expect(filtersHideNamedProduct(snapshot, "OG Kush", filters)).toBe(true)
    // Still only for an exact visible title.
    expect(filtersHideNamedProduct(snapshot, "OG Kush Extra", filters)).toBe(false)
    expect(filtersHideNamedProduct(snapshot, "OG Kush", filters, ["sc_other"])).toBe(false)
  })

  it("does not treat an unset price or in-stock filter as hiding", () => {
    const snapshot = buildSnapshot(lightRows(PRODUCTS))
    expect(filtersHideNamedProduct(snapshot, "OG Kush", { price_min: null, price_max: null, in_stock: false })).toBe(false)
  })
})

// Every filter key the rules parser can return (and every key of Filters) has a stated treatment, and every key that
// can narrow results makes the rescue fire. A new filter key fails here until it is judged.
describe("no filter key goes unjudged", () => {
  const snapshot = buildSnapshot(lightRows([...PRODUCTS, { ...CANDY, id: "p-rel", title: "Calm Cartridge", feelings: ["relaxed"] }]))
  const queries = [
    "og kush", "candy under $20", "sativa vapes in stock", "chill gummies", "cheap 3.5g flower", "relaxed indica",
    "something like gelato but cheaper", "jeeter baby jeeter", "aaa flower between $20 and $40", "newest edibles",
  ]
  const keys = new Set<string>(Object.keys(emptyFilters()))
  for (const q of queries) for (const k of Object.keys(parseRules(q, snapshot.vocab).filters)) keys.add(k)

  // A value no product carries, per key that can narrow a result.
  const probes: Record<string, unknown> = {
    categories: ["no-such-category"],
    brands: ["no-such-brand"],
    subcategories: ["no-such-subcategory"],
    strain_types: ["no-such-strain"],
    tiers: ["no-such-tier"],
    product_types: ["no-such-line"],
    sizes: ["999g"],
    feelings: ["no-such-feeling"],
    price_min: 0,
    price_max: 1000000,
    in_stock: true,
  }
  const harmless: Record<string, unknown> = { sort: "price_asc", text: "og kush", similar_to: { id: "x", handle: "x", title: "x" } }

  it.each(Array.from(keys))("states a treatment for %s", (key) => {
    const treatment = (EXACT_NAME_FILTER_TREATMENT as Record<string, string>)[key]
    expect(["judged", "assumed_hiding", "never_hides"]).toContain(treatment)
    if (treatment === "never_hides") {
      expect(key in harmless).toBe(true)
      expect(filtersHideNamedProduct(snapshot, "OG Kush", { [key]: harmless[key] })).toBe(false)
    } else {
      expect(key in probes).toBe(true)
      expect(filtersHideNamedProduct(snapshot, "OG Kush", { [key]: probes[key] })).toBe(true)
    }
  })

  it("lists no treatment for a key that does not exist", () => {
    expect(Object.keys(EXACT_NAME_FILTER_TREATMENT).sort()).toEqual(Array.from(keys).sort())
  })
})
