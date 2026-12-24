import { parseCsv } from "../csv"
import { evaluateRows } from "../import-rows"
import { parseSheet, TEMPLATE_COLUMNS } from "../sheet"
import { buildTemplateCsv } from "../template"
import { product } from "./helpers"

const catalog = [
  product("blue-dream", {
    legacy_id: "p111",
    skus: ["BD-1"],
    title: "Blue Dream, Sativa",
    state: {
      thc_percentage: 24.1,
      effects: ["relaxed", "uplifted"],
      coa_url: "https://labs.example.com/bd.pdf",
      lab_tested_at: "2026-03-15",
      potency_unit: "percent",
    },
    meta: { data_source: "manual", updated_by: "u", lab_updated_at: null },
  }),
  product("gummies", { categories: ["Edibles"], skus: ["G-1"], state: { thc_percentage: 0 } }),
]

describe("template", () => {
  it("has the upload columns in order and one row per product", () => {
    const grid = parseCsv(buildTemplateCsv(catalog, { prefill: false }))
    expect(grid[0]).toEqual(TEMPLATE_COLUMNS)
    expect(grid).toHaveLength(3)
    const row = Object.fromEntries(TEMPLATE_COLUMNS.map((c, i) => [c, grid[1][i]]))
    expect(row).toMatchObject({
      handle: "blue-dream",
      legacy_id: "p111",
      sku: "BD-1",
      product_title: "Blue Dream, Sativa",
      category: "Flower",
      expected_unit: "percent",
      thc_percentage: "",
      coa_url: "",
    })
    expect(grid[2][TEMPLATE_COLUMNS.indexOf("expected_unit")]).toBe("mg")
  })

  it("prefills stored values, but not the placeholder zero", () => {
    const grid = parseCsv(buildTemplateCsv(catalog, { prefill: true }))
    const col = (name: string) => TEMPLATE_COLUMNS.indexOf(name)
    expect(grid[1][col("thc_percentage")]).toBe("24.1")
    expect(grid[1][col("effects")]).toBe("relaxed; uplifted")
    expect(grid[1][col("lab_tested_at")]).toBe("2026-03-15")
    expect(grid[2][col("thc_percentage")]).toBe("")
  })

  it("re-uploading a prefilled export changes nothing", () => {
    const csv = buildTemplateCsv(catalog, { prefill: true })
    const rows = evaluateRows(parseSheet(parseCsv(csv)).rows, catalog)
    expect(rows.map((r) => r.status)).toEqual(["no_change", "no_change"])
  })

  it("a blank template uploads as no change", () => {
    const csv = buildTemplateCsv(catalog, { prefill: false })
    const rows = evaluateRows(parseSheet(parseCsv(csv)).rows, catalog)
    expect(rows.map((r) => r.status)).toEqual(["no_change", "no_change"])
  })
})
