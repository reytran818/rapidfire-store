jest.mock("@medusajs/framework/http", () => ({
  ...jest.requireActual("@medusajs/framework/http"),
  authenticate: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}))
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { GET, POST } from "../../../api/store/recommendations/for-you/route"
import { primeSnapshotMemory, resetSnapshotMemory } from "../snapshot-store"
import { order, row, snapshotOf } from "./fixtures"

function fixture(legacy: boolean) {
  resetSnapshotMemory()
  const snapshot = snapshotOf([row("SOURCE", { legacyId: "old_source" }), row("PRODUCT")])
  primeSnapshotMemory(snapshot, Date.now())
  const state = { channels: ["sc_1", "sc_b"], status: "published", failed: false, title: "SOURCE" }
  const purchase = order("purchase", { customer: "cus_test", lines: legacy
    ? [{ legacyProduct: "old_source", legacyDenomination: 0.125 }] : ["SOURCE"] })
  const graph = async ({ entity, filters }: { entity: string; filters: Record<string, any> }) => {
    if (entity === "order") return { data: [purchase] }
    if (entity === "product") {
      // Fail the anchor lookup independently of the subsequent candidate-card batch.
      if (state.failed && filters.id.length === 1 && filters.id[0] === "SOURCE") {
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "membership unavailable")
      }
      return { data: filters.id.map((id: string) => ({
        id, handle: id.toLowerCase(), title: id === "SOURCE" ? state.title : id,
        status: id === "SOURCE" ? state.status : "published",
        sales_channels: (id === "SOURCE" ? state.channels : ["sc_b"]).map(id => ({ id })),
        variants: [{ id: `${id}_v1`, metadata: { denomination: 0.125 } }],
      })) }
    }
    if (entity === "product_variant") return { data: filters.id.map((id: string) => ({
      id, manage_inventory: true, calculated_price: { calculated_amount: 40 },
    })) }
    if (entity === "sales_channel_locations") return { data: [{ stock_location_id: "loc_test" }] }
    if (entity === "product_variant_inventory_items") return { data: filters.variant_id.map((id: string) => ({
      variant_id: id, required_quantity: 1,
      inventory: { location_levels: [{ location_id: "loc_test", available_quantity: 10 }] },
    })) }
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `Unexpected entity ${entity}`)
  }
  const scope = { resolve: (key: string) => key === ContainerRegistrationKeys.PG_CONNECTION
    ? { raw: async () => ({ rows: [{ order_id: "purchase", total: 40 }] }) } : { graph } }
  const read = async (handler: typeof POST) => {
    const res = { json: jest.fn(), setHeader: jest.fn() }
    await handler({
      query: { limit: "1" }, body: { limit: 1 },
      auth_context: { actor_id: "cus_test", actor_type: "customer" },
      publishable_key_context: { sales_channel_ids: ["sc_b"] }, scope,
    } as never, res as never)
    return res.json.mock.calls[0][0]
  }
  return { state, snapshot, read }
}

describe.each([["GET", GET], ["POST", POST]] as const)("For you %s", (_method, handler) => {
  describe.each([false, true])("legacy product reference: %s", (legacy) => {
    it.each(["removed-channel", "unpublished", "failed-lookup"])("drops a purchased anchor after %s", async (failure) => {
      const f = fixture(legacy)
      expect(await f.read(handler)).toMatchObject({
        personalized: true, based_on: { purchases: true, viewed: false },
        items: [{ id: "PRODUCT", reason: "Because you bought SOURCE" }],
      })
      if (failure === "removed-channel") f.state.channels = ["sc_1"]
      else if (failure === "unpublished") f.state.status = "draft"
      else f.state.failed = true
      expect(await f.read(handler)).toMatchObject({
        personalized: false, based_on: { purchases: false, viewed: false },
        items: [{ id: "PRODUCT", reason: "Popular in Flower", basis: "popular" }],
      })
      expect(f.snapshot.products.SOURCE.title).toBe("SOURCE")
    })

    it("names the verified current purchased identity instead of the snapshot title", async () => {
      const f = fixture(legacy)
      await f.read(handler)
      f.state.title = "Current source"
      expect(await f.read(handler)).toMatchObject({
        based_on: { purchases: true, viewed: false },
        items: [{ id: "PRODUCT", reason: "Because you bought Current source" }],
      })
      expect(f.snapshot.products.SOURCE.title).toBe("SOURCE")
    })
  })
})
