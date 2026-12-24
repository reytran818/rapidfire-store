jest.mock("@medusajs/framework/workflows-sdk", () => ({
  ...jest.requireActual("@medusajs/framework/workflows-sdk"),
  createStep: (_id: string, invoke: unknown) => invoke,
}))
jest.mock("../../search/catalog", () => ({ refreshCatalogNow: jest.fn(async () => {}) }))

import path from "node:path"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { catalogChangeEvents } from "../events"
import { resolveChange } from "../resolve"
import storefrontRevalidation, { config as storefrontConfig } from "../../../subscribers/storefront-revalidation"
import searchIndexRefresh, { config as searchConfig } from "../../../subscribers/search-index-refresh"
import { refreshCatalogNow } from "../../search/catalog"

const LinkModuleService = require(path.join(path.dirname(require.resolve("@medusajs/link-modules")), "services/link-module-service")).default
const { detachProductsFromSalesChannelsStep } = require(path.join(path.dirname(require.resolve("@medusajs/core-flows")), "sales-channel/steps/detach-products-from-sales-channels"))

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers()
  process.env.REVALIDATE_SECRET = "test-secret-with-at-least-thirty-two-characters"
  process.env.STOREFRONT_REVALIDATE_URL = "https://example.com/api/revalidate"
})
afterEach(() => {
  jest.useRealTimers()
  delete process.env.REVALIDATE_SECRET
  delete process.env.STOREFRONT_REVALIDATE_URL
})

it("refreshes both consumers from the installed channel-management detach step and link service", async () => {
  const events: Array<{ name: string; data: { id: string } }> = []
  const repository = {
    getFreshManager: () => ({}),
    transaction: async (work: (manager: object) => Promise<unknown>) => work({}),
    serialize: async (rows: unknown) => rows,
  }
  const dismiss = jest.fn(async () => [{ id: "prodsc_removed" }])
  const service = new LinkModuleService({
    baseRepository: repository, linkService: { dismiss }, primaryKey: "product_id", foreignKey: "sales_channel_id",
    entityName: "LinkProductSalesChannel", serviceName: "product_sales_channel",
    [Modules.EVENT_BUS]: { emit: async (batch: typeof events) => { events.push(...batch) } },
  }, {})
  const remoteLink = { dismiss: async (links: Array<Record<string, Record<string, string>>>) => {
    await service.dismiss(links.map((link) => [link.product.product_id, link.sales_channel.sales_channel_id]))
  } }
  await detachProductsFromSalesChannelsStep({ links: [{ product_id: "prod_a", sales_channel_id: "sc_web" }] }, {
    container: { resolve: (key: string) => {
      expect(key).toBe(ContainerRegistrationKeys.LINK)
      return remoteLink
    } },
  })
  expect(dismiss).toHaveBeenCalledWith([{ product_id: "prod_a", sales_channel_id: "sc_web" }], expect.anything())
  expect(events).toEqual([expect.objectContaining({ name: "LinkProductSalesChannel.detached", data: { id: "prodsc_removed" } })])
  const event = events[0]
  expect(catalogChangeEvents).toContain(event.name)
  expect(storefrontConfig.event).toContain(event.name)
  expect(searchConfig.event).toContain(event.name)
  const enqueue = jest.fn(async () => {})
  await storefrontRevalidation({ event, container: { resolve: () => ({ enqueue }) } } as never)
  expect(enqueue).toHaveBeenCalledWith([{ name: event.name, id: "prodsc_removed" }])
  const graph = jest.fn(async () => ({ data: [] })) // the dismissed link is no longer readable
  expect(await resolveChange({ graph }, [{ name: event.name, id: "prodsc_removed" }])).toMatchObject({ all: true })
  const rows = { rows: [] }
  const database = { raw: jest.fn().mockResolvedValue(rows) }
  const prices = [{ id: "price_set_a", calculated_amount: 20 }]
  const pricing = { calculatePrices: jest.fn().mockResolvedValue(prices) }
  const container = { resolve: (key: string) => {
    if (key === ContainerRegistrationKeys.PG_CONNECTION) return database
    if (key === Modules.PRICING) return pricing
    throw new Error(`Unexpected dependency: ${key}`)
  } }
  await searchIndexRefresh({ event, container } as never)
  await jest.advanceTimersByTimeAsync(3000)
  expect(refreshCatalogNow).toHaveBeenCalledTimes(1)
  expect(refreshCatalogNow).toHaveBeenCalledWith({ raw: expect.any(Function), calculatePrices: expect.any(Function) })
  const [db] = jest.mocked(refreshCatalogNow).mock.calls[0]
  await expect(db.raw("select ?", [1])).resolves.toBe(rows)
  expect(database.raw).toHaveBeenCalledWith("select ?", [1])
  const filters = { id: ["price_set_a"] }
  const context = { context: { currency_code: "usd", quantity: 1 } }
  await expect(db.calculatePrices!(filters, context)).resolves.toBe(prices)
  expect(pricing.calculatePrices).toHaveBeenCalledWith(filters, context)
})

it("resolves attached link ids to product handles and sweeps previous membership", async () => {
  const name = "LinkProductSalesChannel.attached"
  expect(catalogChangeEvents).toContain(name)
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: entity === "product_sales_channel"
    ? [{ id: "prodsc_added", product_id: "prod_a" }]
    : [{ id: "prod_a", handle: "alpha" }] }))
  expect(await resolveChange({ graph }, [{ name, id: "prodsc_added" }])).toMatchObject({ products: [{ id: "prod_a", handle: "alpha" }], all: true })
})

it.each(["LinkProductSalesChannel.attached", "LinkProductSalesChannel.detached"])("enqueues a broad sweep when %s has no usable id", async (name) => {
  const enqueue = jest.fn(async () => {})
  await storefrontRevalidation({ event: { name, data: {} }, container: { resolve: () => ({ enqueue }) } } as never)
  expect(enqueue).toHaveBeenCalledWith([{ name, id: "catalog_membership" }])
  expect(await resolveChange({ graph: async () => ({ data: [] }) }, [{ name, id: "catalog_membership" }])).toMatchObject({ all: true })
})
