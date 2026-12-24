jest.mock("../../search/catalog", () => ({ refreshCatalogNow: jest.fn().mockResolvedValue(undefined) }))
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { catalogChangeEvents } from "../events"
import { refreshCatalogNow } from "../../search/catalog"
import searchIndexRefresh, { config as searchConfig } from "../../../subscribers/search-index-refresh"
import { resolveChange } from "../resolve"

it("covers direct-module changes and workflow changes without duplicate subscriptions", () => {
  expect(catalogChangeEvents).toEqual(expect.arrayContaining([
    "strain.strain-profile.created", "strain.strain-profile.updated", "strain.strain-profile.deleted", "strain.strain-profile.restored",
    "product.created", "product.updated", "product.deleted",
    "product-variant.created", "product-variant.updated", "product-variant.deleted",
    "pricing.price.updated", "pricing.price.deleted", "pricing.price-list.updated",
    "inventory.inventory-level.updated", "inventory.reservation-item.updated", "reservation-item.deleted",
    "product.product-category.updated", "product-category.deleted", "promotion.promotion.updated",
  ]))
  expect(new Set(catalogChangeEvents).size).toBe(catalogChangeEvents.length)
})

it("refreshes search for the same lab mutations as the storefront", () => {
  const { config } = require("../../../subscribers/search-index-refresh")
  expect(config.event).toEqual(expect.arrayContaining(["strain.strain-profile.updated", "strain.strain-profile.deleted"]))
})

it("refreshes catalog dependencies and search after a lab value is removed", async () => {
  jest.useFakeTimers()
  try {
    const name = "strain.strain-profile.updated"
    const event = { name, data: { id: "strain_a" } }
    expect(catalogChangeEvents).toContain(name)
    expect(searchConfig.event).toContain(name)
    const query = { graph: jest.fn(async ({ entity }: { entity: string }) => ({ data: entity === "product_strain_profile"
      ? [{ id: "link_a", product_id: "prod_a" }]
      : [{ id: "prod_a", handle: "alpha", strain_profile: { brands: [], thc_percentage: null } }] })) }
    const change = await resolveChange(query, [{ name, id: event.data.id }])
    expect(change).toMatchObject({ products: [{ id: "prod_a", handle: "alpha" }], all: true })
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
    expect(refreshCatalogNow).not.toHaveBeenCalled()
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
  } finally {
    jest.useRealTimers()
  }
})
