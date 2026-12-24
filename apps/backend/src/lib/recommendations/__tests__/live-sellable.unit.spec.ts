jest.mock("../../catalog-summary/availability", () => ({
  getWholeLineAvailability: jest.fn(async (_query, { variant_ids }) => Object.fromEntries(
    variant_ids.map((id: string) => [id, { availability: 10 }])
  )),
}))
import { isSellableRow, loadSellableProductIds } from "../live"
import { alsoBought, recentlyViewed } from "../service"
import { primeSnapshotMemory, resetSnapshotMemory } from "../snapshot-store"
import { row, snapshotOf } from "./fixtures"

type Status = { status: string; channels: string[] }

// A fake query layer with published status, current prices and available variants.
function fakeScope(catalog: Record<string, Status>) {
  const graph = jest.fn(async (args: { entity: string; filters?: { id?: string[] } }) => {
    if (args.entity === "product_variant") return { data: (args.filters?.id ?? []).map((id) => ({
      id, manage_inventory: true, calculated_price: { calculated_amount: 40 },
    })) }
    if (args.entity !== "product") throw new Error("not under test")
    return {
      data: (args.filters?.id ?? [])
        .filter((id) => catalog[id])
        .map((id) => ({ id, handle: id.toLowerCase(), title: id, status: catalog[id].status, sales_channels: catalog[id].channels.map((c) => ({ id: c })), variants: [{ id: `${id}_v1` }] })),
    }
  })
  return { graph, scope: { resolve: () => ({ graph }) as never } }
}

const rows = [
  row("SRC", { brand: "zatomic" }),
  row("A", { brand: "zatomic" }),
  row("B", { brand: "zatomic" }),
  row("C"),
]

beforeEach(() => {
  resetSnapshotMemory()
  primeSnapshotMemory(snapshotOf(rows, []), Date.now())
})

describe("isSellableRow", () => {
  it("needs published status and the store's sales channel", () => {
    expect(isSellableRow({ id: "x", status: "published", sales_channels: [{ id: "sc_1" }] }, "sc_1")).toBe(true)
    expect(isSellableRow({ id: "x", status: "draft", sales_channels: [{ id: "sc_1" }] }, "sc_1")).toBe(false)
    expect(isSellableRow({ id: "x", status: "published", sales_channels: [{ id: "sc_other" }] }, "sc_1")).toBe(false)
    expect(isSellableRow({ id: "x", status: "published", sales_channels: [] }, "sc_1")).toBe(false)
    expect(isSellableRow({ id: "x", status: "published", sales_channels: [] }, null)).toBe(true)
  })
})

describe("loadSellableProductIds", () => {
  it("drops unpublished, out-of-channel and deleted products on every request", async () => {
    const { graph, scope } = fakeScope({
      A: { status: "published", channels: ["sc_1"] },
      B: { status: "draft", channels: ["sc_1"] },
      C: { status: "published", channels: ["sc_2"] },
    })
    const snapshot = { sales_channel_id: "sc_1" }
    const ids = ["A", "B", "C", "GONE"]
    expect([...(await loadSellableProductIds(scope, snapshot, ids))]).toEqual(["A"])
    await loadSellableProductIds(scope, snapshot, ids)
    expect(graph).toHaveBeenCalledTimes(2)
    await loadSellableProductIds(scope, snapshot, ids)
    expect(graph).toHaveBeenCalledTimes(3)
  })

  it("hides every id when sellability cannot be verified", async () => {
    const scope = {
      resolve: () =>
        ({
          graph: async () => {
            throw new Error("db down")
          },
        }) as never,
    }
    expect([...(await loadSellableProductIds(scope, { sales_channel_id: "sc_1" }, ["A", "B"]))].sort()).toEqual([])
  })
})

describe("rails re-check status and sales channel live", () => {
  it("also-bought drops a product unpublished since the snapshot was built and still fills the rail", async () => {
    const { scope } = fakeScope({
      SRC: { status: "published", channels: ["sc_1"] },
      A: { status: "draft", channels: ["sc_1"] },
      B: { status: "published", channels: ["sc_1"] },
      C: { status: "published", channels: ["sc_1"] },
    })
    const out = await alsoBought(scope, "SRC", 2)
    const ids = out.items.map((i) => i.id)
    expect(ids).not.toContain("A")
    expect(ids).toHaveLength(2)
  })

  it("recently viewed hides unpublished and out-of-channel products immediately, keeping order", async () => {
    const { scope } = fakeScope({
      A: { status: "published", channels: ["sc_1"] },
      B: { status: "draft", channels: ["sc_1"] },
      C: { status: "published", channels: ["sc_other"] },
      SRC: { status: "published", channels: ["sc_1"] },
    })
    // Current price and stock preserve the visible recent-product order.
    const out = await recentlyViewed(scope, ["SRC", "B", "C", "A", "unknown"])
    expect(out.items.map((i) => i.id)).toEqual(["SRC", "A"])
  })
})
