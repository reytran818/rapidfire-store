import shopSettingsRevalidation, { config } from "../../../subscribers/shop-settings-revalidation"
import { catalogChangeEvents } from "../../storefront-revalidation/events"
import { REVALIDATION_QUEUE } from "../../storefront-revalidation/queue"

const secret = "s".repeat(40)
const run = (data: unknown) => {
  const enqueued: unknown[][] = []
  const container = { resolve: (k: string) => (k === REVALIDATION_QUEUE ? { enqueue: async (e: unknown[]) => void enqueued.push(e) } : { warn: () => undefined }) }
  return shopSettingsRevalidation({ event: { name: "shop-settings.updated", data }, container } as never).then(() => enqueued)
}
beforeEach(() => { process.env.REVALIDATE_SECRET = secret; process.env.STOREFRONT_REVALIDATE_URL = "https://shop.example.com/api/revalidate" })
afterEach(() => { delete process.env.REVALIDATE_SECRET; delete process.env.STOREFRONT_REVALIDATE_URL })

it("is its own subscription, never a catalog change", () => {
  expect(config.event).toBe("shop-settings.updated")
  expect(catalogChangeEvents).not.toContain("shop-settings.updated")
})

it("queues one event per known kind, and drops anything else", async () => {
  expect(await run({ kinds: ["contact", "contact", "dashboard", "../x"] })).toEqual([[
    { name: "shop-settings.updated", id: "contact" }, { name: "shop-settings.updated", id: "dashboard" },
  ]])
  expect(await run({ kinds: ["nope"] })).toEqual([])
  expect(await run({ keys: ["business.contact_phone"] })).toEqual([])
})

it("does nothing until the revalidation secret and address are set", async () => {
  delete process.env.STOREFRONT_REVALIDATE_URL
  expect(await run({ kinds: ["contact"] })).toEqual([])
})
