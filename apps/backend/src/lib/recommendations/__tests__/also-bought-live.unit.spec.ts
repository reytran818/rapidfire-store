jest.mock("../../catalog-summary/availability", () => ({
  getWholeLineAvailability: jest.fn(),
}))
import { getWholeLineAvailability } from "../../catalog-summary/availability"
import { alsoBought } from "../service"
import { loadLiveVariants } from "../live"
import { primeSnapshotMemory, resetSnapshotMemory } from "../snapshot-store"
import { row, snapshotOf } from "./fixtures"

beforeEach(() => {
  resetSnapshotMemory()
  jest.clearAllMocks()
})

it("shows current calculated prices and removes sold-out cards even with warmed live caches", async () => {
  const snapshot = snapshotOf([row("SRC"), row("A"), row("B")])
  primeSnapshotMemory(snapshot, Date.now())
  let price = 40
  let stock = 10
  const graph = jest.fn(async ({ entity, filters }) => ({ data: filters.id.map((id: string) => entity === "product"
    ? { id, handle: id.toLowerCase(), title: id, status: "published", sales_channels: [{ id: "sc_1" }], variants: [{ id: `${id}_v1` }] }
    : { id, manage_inventory: true, allow_backorder: false, calculated_price: { calculated_amount: price } }) }))
  jest.mocked(getWholeLineAvailability).mockImplementation(async (_query, { variant_ids }) => Object.fromEntries(
    variant_ids.map((id) => [id, { availability: id === "A_v1" ? stock : 10 }])
  ) as never)
  const scope = { resolve: () => ({ graph }) as never }
  await loadLiveVariants(scope, snapshot, ["A_v1", "B_v1"])
  expect((await alsoBought(scope, "SRC", 2)).items.every((card) => card.from_price === 40)).toBe(true)
  price = 27
  stock = 0
  const result = await alsoBought(scope, "SRC", 2)
  expect(result.items.map((card) => card.id)).toEqual(["B"])
  expect(result.items[0]).toMatchObject({ from_price: 27, in_stock: true })
})

it("hides public priced cards when current price or availability cannot be verified", async () => {
  primeSnapshotMemory(snapshotOf([row("SRC"), row("A")]), Date.now())
  const scope = { resolve: () => ({ graph: async () => { throw new Error("unavailable") } }) as never }
  expect((await alsoBought(scope, "SRC", 2)).items).toEqual([])
})

it("hides a card when only unpriced variants are available and priced variants are sold out", async () => {
  primeSnapshotMemory(snapshotOf([row("SRC"), row("A", { sizes: [
    { id: "A_v1", denomination: 0.125, price: 40 },
    { id: "A_v2", denomination: 0.25, price: 70 },
  ] })]), Date.now())
  const scope = { resolve: () => ({ graph: async ({ entity, filters }: { entity: string; filters: { id: string[] } }) => ({
    data: filters.id.map((id) => entity === "product"
      ? { id, handle: id.toLowerCase(), title: id, status: "published", sales_channels: [{ id: "sc_1" }], variants: [{ id: `${id}_v1` }, { id: `${id}_v2` }] }
      : { id, manage_inventory: true, calculated_price: { calculated_amount: id === "A_v1" ? null : 27 } }),
  }) }) as never }
  jest.mocked(getWholeLineAvailability).mockImplementation(async (_query, { variant_ids }) => Object.fromEntries(
    variant_ids.map((id) => [id, { availability: id === "A_v2" ? 0 : 10 }])
  ) as never)
  expect((await alsoBought(scope, "SRC", 2)).items).toEqual([])
})
