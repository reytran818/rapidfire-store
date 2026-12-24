import { readAllPages } from "../paging"
import { appliedCoaProductIds } from "../../../api/admin/lab-data/helpers"

describe("readAllPages", () => {
  it("reads every row past any fixed cap, and stops on a short page", async () => {
    const rows = Array.from({ length: 5003 }, (_, i) => i)
    const fetch = jest.fn(async (skip: number, take: number) => rows.slice(skip, skip + take))
    expect(await readAllPages(fetch)).toHaveLength(5003)
    expect(fetch).toHaveBeenCalledTimes(6)
  })
  it("handles an empty list and an exact multiple of the page size", async () => {
    expect(await readAllPages(async () => [])).toEqual([])
    const rows = Array.from({ length: 2000 }, (_, i) => i)
    expect(await readAllPages(async (s, t) => rows.slice(s, s + t))).toHaveLength(2000)
  })
})

describe("appliedCoaProductIds with more than 5000 applied readings", () => {
  it("still finds a product whose reading is beyond the first 5000 rows", async () => {
    const rows = Array.from({ length: 5200 }, (_, i) => ({ applied_product_id: `prod_${i}` }))
    const service = {
      listCoaExtractions: jest.fn(async (_f: unknown, o: { skip?: number; take?: number }) => rows.slice(o.skip ?? 0, (o.skip ?? 0) + (o.take ?? 5000))),
    }
    const found = await appliedCoaProductIds({ resolve: () => service }, ["prod_5100", "prod_1"])
    expect(found.has("prod_5100")).toBe(true)
    expect(found.has("prod_1")).toBe(true)
  })
})
