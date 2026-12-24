import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { catalogChangeEvents } from "../../storefront-revalidation/events"
import { resolveChange } from "../../storefront-revalidation/resolve"
import { DEAL_CHANGED_EVENT, emitDealChanged } from "../revalidate"

const credential = "test-secret-with-at-least-thirty-two-characters"

describe("deal revalidation", () => {
  it("emits one event naming the deal", async () => {
    const emit = jest.fn().mockResolvedValue(undefined)
    await emitDealChanged({ resolve: (key: string) => (key === Modules.EVENT_BUS ? { emit } : undefined) } as never, "extracts-3g")
    expect(emit).toHaveBeenCalledWith({ name: "deals.deal.updated", data: { id: "extracts-3g" } })
  })

  it("never fails the save when the bus is down, and logs once", async () => {
    const warn = jest.fn()
    const container = { resolve: (key: string) => (key === ContainerRegistrationKeys.LOGGER ? { warn } : { emit: () => Promise.reject(new Error("down")) }) }
    await expect(emitDealChanged(container as never, "d1")).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("the storefront subscriber listens for it and resolves it to a full sweep (which carries the deals tag)", async () => {
    expect(catalogChangeEvents).toContain(DEAL_CHANGED_EVENT)
    const change = await resolveChange({ graph: jest.fn(async () => ({ data: [] })) }, [{ name: DEAL_CHANGED_EVENT, id: "extracts-3g" }])
    expect(change.all).toBe(true)
  })

  it("the subscriber persists the emitted job to the revalidation queue", async () => {
    process.env.REVALIDATE_SECRET = credential
    process.env.STOREFRONT_REVALIDATE_URL = "https://example.com/api/revalidate"
    try {
      const enqueue = jest.fn().mockResolvedValue(undefined)
      const container = { resolve: (key: string) => (key === "storefrontRevalidationQueue" ? { enqueue } : { warn: jest.fn() }) }
      const subscriber = require("../../../subscribers/storefront-revalidation").default
      await subscriber({ event: { name: DEAL_CHANGED_EVENT, data: { id: "extracts-3g" } }, container })
      expect(enqueue).toHaveBeenCalledWith([{ name: DEAL_CHANGED_EVENT, id: "extracts-3g" }])
    } finally {
      delete process.env.REVALIDATE_SECRET
      delete process.env.STOREFRONT_REVALIDATE_URL
    }
  })
})
