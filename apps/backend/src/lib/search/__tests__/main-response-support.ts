// Shared by main-response.unit.spec.ts and by the throw-away generator that was run against main itself to
// produce main-responses.json (see that file's "provenance"): the SAME catalog rows and the SAME mocked database
// answers go into both smartSearch of main and smartSearch of this branch. It depends only on fixtures.ts, which
// main has too.

import type { Db } from "../db"
import { lightRows, searchRow } from "./fixtures"

/** The catalog main-parses.json was produced with (identical to the rows of main-equality.unit.spec.ts). */
export function catalogRows() {
  const base = lightRows().map((row, i) => ({ ...row, feelings: i === 0 ? ["relaxed", "energetic", "sleepy", "happy"] : [] }))
  const extra = lightRows([
    { id: "sj", title: "Sleepy Joe", category: "flower", categoryName: "Flower" },
    { id: "hc", title: "Camp Fire", brand: "Happy Camper", brandSlug: "happy-camper", category: "flower", categoryName: "Flower" },
    { id: "cb", title: "Mint Bites", brand: "Chill Brothers", brandSlug: "chill-brothers", category: "edibles", categoryName: "Edibles" },
    { id: "hh", title: "House Flower", category: "flower", categoryName: "Flower", tier: "happy-hour" },
    { id: "nf", title: "Plain Value Flower", category: "flower", categoryName: "Flower", tier: "no-frills" },
  ]).map((row) => ({ ...row, feelings: [] as string[] }))
  return [...base, ...extra]
}

/** What the mocked database answers to every search statement. */
export type DbKind = "hits" | "none"

// Rows as the search SQL returns them, every query word matched. Two of them carry the fields an AI-suggested
// feeling would put on a row (main never reads them, this branch does).
function hitRows() {
  const all = Array(12).fill(true)
  const titles = ["Sleepy Joe", "Wedding Cake", "Blue Dream", "Product 3", "Product 4"]
  return titles.map((title, i) =>
    searchRow({ title, id: `m${i}`, price: 20 + i }, all, {
      total_n: titles.length,
      ...(i < 2 ? { effects_source: "ai_suggested", feelings: ["relaxed"] } : {}),
    })
  )
}

export function mockDb(kind: DbKind): Db {
  return {
    raw: async () => ({ rows: kind === "hits" ? hitRows() : [] }),
  }
}
