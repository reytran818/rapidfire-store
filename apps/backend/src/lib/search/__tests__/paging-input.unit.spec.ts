import { parseSearchQuery } from "../http"
import { buildSearchSql } from "../query"

it.each([undefined, "-1", "1.5", "Infinity", "1; drop table products", "2147483648"])("defaults an invalid offset to zero (%s)", (offset) => {
  expect(parseSearchQuery({ q: "flower", offset }).offset).toBe(0)
})
it("accepts a whole offset without changing the per-page limit", () => {
  expect(parseSearchQuery({ q: "flower", offset: ["96", "0"], limit: "999" })).toMatchObject({ offset: 96, limit: 60 })
})
it("binds the SQL offset and resolves equal-sort ties with the product id", () => {
  const query = buildSearchSql({ tokens: [], filters: {}, sort: "price_asc", limit: 48, offset: 96, salesChannelIds: ["channel"] })
  expect(query.sql).toContain("d.product_id asc limit ? offset ?")
  expect(query.bindings.slice(-2)).toEqual([48, 96])
  expect((query.sql.match(/\?/g) ?? []).length).toBe(query.bindings.length)
})
