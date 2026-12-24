import { parseCsv } from "../csv"
import { evaluateRows, summariseRows } from "../import-rows"
import { parseSheet } from "../sheet"
import { product } from "./helpers"

const NOW = new Date("2026-10-11T00:00:00Z")

const catalog = [
  product("blue-dream", { legacy_id: "p111", skus: ["BD-1"], categories: ["Flower"], state: { thc_percentage: 20, effects: ["relaxed"] } }),
  product("gummies", { legacy_id: "p222", skus: ["GM-1"], categories: ["Edibles"] }),
  product("tincture", { legacy_id: "p333", skus: ["TN-1"], categories: ["Edibles"] }),
  product("vape", { legacy_id: "p444", skus: ["VP-1"], categories: ["Vapes"] }),
]

function run(csv: string) {
  return evaluateRows(parseSheet(parseCsv(csv)).rows, catalog, NOW)
}

describe("evaluateRows", () => {
  const csv = [
    "handle,legacy_id,sku,thc_percentage,cbd_percentage,thc_mg_per_unit,thc_mg_total,effects,coa_url,lab_tested_at",
    "blue-dream,,,24.1,0.2,,,Uplifting;relaxed,https://labs.example.com/bd.pdf,2026-03-15",
    "gummies,,,,,10,100,,,",
    "vape,,,150,,,,,,",
    "nonexistent,,,20,,,,,,",
    ",,TN-1,CLEAR,,,,,,",
  ].join("\r\n")

  it("builds a dry-run diff per row", () => {
    const rows = run(csv)
    expect(rows.map((r) => r.status)).toEqual(["ready", "ready", "error", "unmatched", "no_change"])

    const [flower, gummies, bad, missing, clear] = rows
    expect(flower.match).toMatchObject({ handle: "blue-dream", by: "handle" })
    expect(flower.changes.map((c) => [c.field, c.before, c.after])).toEqual([
      ["potency_unit", null, "percent"],
      ["thc_percentage", 20, 24.1],
      ["cbd_percentage", null, 0.2],
      ["effects", ["relaxed"], ["uplifted", "relaxed"]],
      ["lab_tested_at", null, "2026-03-15"],
      ["coa_url", null, "https://labs.example.com/bd.pdf"],
    ])
    expect(gummies.patch).toMatchObject({ potency_unit: "mg", thc_mg_per_unit: 10, thc_mg_total: 100 })
    expect(bad.errors[0].code).toBe("percent_range")
    expect(bad.changes).toEqual([]) // invalid cells never reach the diff
    expect(missing.errors[0].code).toBe("unmatched")
    // CLEAR on a field that is already empty changes nothing.
    expect(clear.changes).toEqual([])
    expect(clear.match?.handle).toBe("tincture")
  })

  it("summarises counts", () => {
    expect(summariseRows(run(csv))).toEqual({
      total: 5,
      ready: 2,
      no_change: 1,
      with_errors: 1,
      unmatched: 1,
      with_warnings: 0,
    })
  })

  it("applies CLEAR to stored values", () => {
    const [row] = run("handle,thc_percentage,effects\nblue-dream,CLEAR,CLEAR\n")
    expect(row.status).toBe("ready")
    expect(row.changes).toEqual([
      { field: "thc_percentage", before: 20, after: null, action: "clear" },
      { field: "effects", before: ["relaxed"], after: [], action: "clear" },
    ])
  })

  it("leaves untouched fields alone when cells are empty", () => {
    const [row] = run("handle,thc_percentage,effects\nblue-dream,,\n")
    expect(row.status).toBe("no_change")
    expect(row.patch).toEqual({})
  })

  it("blocks a second row for the same product", () => {
    const rows = run("handle,sku,thc_percentage\nblue-dream,,21\n,BD-1,22\n")
    expect(rows[0].status).toBe("ready")
    expect(rows[1].status).toBe("error")
    expect(rows[1].errors[0].code).toBe("duplicate_product")
  })

  it("turns an ambiguous match into an error", () => {
    const twin = [
      ...catalog,
      product("twin-a", { skus: ["SHARED"] }),
      product("twin-b", { skus: ["SHARED"] }),
    ]
    const rows = evaluateRows(parseSheet(parseCsv("sku,thc_percentage\nSHARED,20\n")).rows, twin, NOW)
    expect(rows[0].status).toBe("error")
    expect(rows[0].errors[0].code).toBe("ambiguous_match")
  })

  it("keeps warnings on otherwise valid rows", () => {
    const [row] = run("handle,thc_mg_total\nblue-dream,100\n")
    expect(row.status).toBe("ready")
    expect(row.warnings.map((w) => w.code)).toContain("category_unit_mismatch")
  })

  it("is repeatable: the same file evaluates to the same rows", () => {
    expect(run(csv)).toEqual(run(csv))
  })
})
