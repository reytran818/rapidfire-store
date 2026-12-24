import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { repriceBundles } from "../reprice"
import { prepareBundle } from "../bundle-service"
import { DEAL_SEEDS, type DealConfig } from "../config"

jest.mock("../bundle-service", () => ({ prepareBundle: jest.fn() }))
jest.mock("../catalog", () => ({ loadStoreContext: jest.fn(async () => ({ sales_channel_id: "sc", region_id: "reg", currency_code: "usd" })) }))
const prepare = prepareBundle as jest.Mock

const deal = { ...DEAL_SEEDS[0], status: "active" } as DealConfig
const deals = new Map([[deal.id, deal]])
const bundleItem = (variant: string, quantity = 1, instance = "bdl_1") => ({
  variant_id: variant, quantity, metadata: { bundle: { instance_id: instance, deal_id: deal.id, variation_index: 0 } },
})
const container = { resolve: (key: string) => key === ContainerRegistrationKeys.QUERY
  ? { graph: async () => ({ data: [{ id: "cart_1", sales_channel_id: "sc", region_id: "reg", items: [
      { variant_id: "v1", product_id: "p1" }, { variant_id: "v2", product_id: "p2" },
    ] }] }) }
  : undefined } as never

beforeEach(() => prepare.mockReset())

it("prices each instance from its units with today's catalog", async () => {
  prepare.mockResolvedValue({ total_cents: 6600 })
  const result = await repriceBundles(container, "cart_1", [bundleItem("v1", 2), bundleItem("v2")] as never, deals)
  expect(result.get("bdl_1")).toBe(6600)
  expect(prepare).toHaveBeenCalledWith(container, expect.objectContaining({
    deal, variationIndex: 0, selections: [{ product_id: "p1", quantity: 2 }, { product_id: "p2", quantity: 1 }],
  }))
})

it("a pick the deal refuses now is null; other errors propagate", async () => {
  prepare.mockRejectedValueOnce(new MedusaError(MedusaError.Types.INVALID_DATA, "not available"))
  expect((await repriceBundles(container, "cart_1", [bundleItem("v1")] as never, deals)).get("bdl_1")).toBeNull()
  prepare.mockRejectedValueOnce(new Error("db down"))
  await expect(repriceBundles(container, "cart_1", [bundleItem("v1")] as never, deals)).rejects.toThrow("db down")
})

it("skips inactive or unknown deals and carts without bundles (no catalog read)", async () => {
  const draft = new Map([[deal.id, { ...deal, status: "draft" } as DealConfig]])
  expect((await repriceBundles(container, "cart_1", [bundleItem("v1")] as never, draft)).size).toBe(0)
  expect((await repriceBundles(container, "cart_1", [{ variant_id: "v1", quantity: 1, metadata: {} }] as never, deals)).size).toBe(0)
  expect(prepare).not.toHaveBeenCalled()
})
