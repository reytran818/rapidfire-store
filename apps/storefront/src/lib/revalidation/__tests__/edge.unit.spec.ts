import { purgeCatalogEdge } from "../edge"

it("leaves edge purging off unless an adapter is supplied", async () => {
  expect(await purgeCatalogEdge({ tags: ["product:prod_a"], paths: [] })).toBe(false)
})

it("waits for the optional adapter and propagates failure for delivery retries", async () => {
  const plan = { tags: ["product:prod_a"], paths: ["/[countryCode]/products/alpha"] }
  const adapter = jest.fn().mockResolvedValue(undefined)
  expect(await purgeCatalogEdge(plan, adapter)).toBe(true)
  expect(adapter).toHaveBeenCalledWith(plan)
  await expect(purgeCatalogEdge(plan, async () => { throw new Error("Unavailable") })).rejects.toThrow("Unavailable")
})
