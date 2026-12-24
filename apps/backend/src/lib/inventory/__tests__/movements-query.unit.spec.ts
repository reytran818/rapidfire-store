import { buildMovementsWhere, MovementsQuerySchema } from "../movements-query"

const parse = (q: Record<string, unknown>) => MovementsQuerySchema.parse(q)

describe("movements query", () => {
  it("hides starting points by default and shows them on request", () => {
    expect(buildMovementsWhere(parse({})).sql).toMatch(/reason not in \('baseline'\)/)
    expect(buildMovementsWhere(parse({ hide_baseline: "false" })).sql).not.toMatch(/baseline/)
  })
  it("an explicit reason list wins over the baseline rule", () => {
    const w = buildMovementsWhere(parse({ reason: "restock_import,staff_edit" }))
    expect(w.sql).toMatch(/reason = any/)
    expect(w.bindings).toContain('{"restock_import","staff_edit"}')
  })
  it("rejects unknown reasons and clamps paging", () => {
    expect(() => parse({ reason: "made_up" })).toThrow()
    expect(() => parse({ limit: "500" })).toThrow()
    expect(parse({}).limit).toBe(50)
  })
  it("binds every filter instead of putting values in the SQL, and escapes LIKE wildcards", () => {
    const w = buildMovementsWhere(parse({ q: "50%_off", order_id: "order_x'; drop table x;--", from: "2026-10-01" }))
    expect(w.sql).not.toMatch(/drop table/)
    expect(w.bindings).toContain("%50\\%\\_off%")
    expect(w.bindings).toContain("order_x'; drop table x;--")
  })
  it("ignores an unparseable date instead of failing the query", () => {
    expect(buildMovementsWhere(parse({ from: "not a date" })).sql).not.toMatch(/created_at >=/)
  })
})
