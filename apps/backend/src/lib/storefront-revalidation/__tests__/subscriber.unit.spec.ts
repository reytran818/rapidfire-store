const credential = "test-secret-with-at-least-thirty-two-characters"
const enqueue = jest.fn().mockResolvedValue(undefined)
const logger = { warn: jest.fn() }
const container = { resolve: (key: string) => key === "storefrontRevalidationQueue" ? { enqueue } : logger }

beforeEach(() => {
  jest.resetModules()
  jest.clearAllMocks()
  process.env.REVALIDATE_SECRET = credential
  process.env.STOREFRONT_REVALIDATE_URL = "https://example.com/api/revalidate"
})
afterEach(() => {
  delete process.env.REVALIDATE_SECRET
  delete process.env.STOREFRONT_REVALIDATE_URL
  jest.useRealTimers()
})

it("durably enqueues deduplicated catalog ids without waiting for delivery", async () => {
  jest.useFakeTimers()
  const subscriber = require("../../../subscribers/storefront-revalidation").default
  let settled = false
  const work = subscriber({ event: { name: "pricing.price.updated", data: { id: ["price_a", "price_b", "price_a"] } }, container }).then(() => { settled = true })
  for (let i = 0; i < 10; i++) await Promise.resolve()
  expect(settled).toBe(true)
  await work
  expect(enqueue).toHaveBeenCalledWith([
    { name: "pricing.price.updated", id: "price_a" },
    { name: "pricing.price.updated", id: "price_b" },
  ])
})

it("remains off without configuration and ignores malformed identifiers", async () => {
  const subscriber = require("../../../subscribers/storefront-revalidation").default
  delete process.env.REVALIDATE_SECRET
  await subscriber({ event: { name: "product.updated", data: { id: "prod_a" } }, container })
  process.env.REVALIDATE_SECRET = credential
  await subscriber({ event: { name: "product.updated", data: { id: "../account" } }, container })
  expect(enqueue).not.toHaveBeenCalled()
})

it("rejects an unpersisted enqueue without exposing transport details", async () => {
  const subscriber = require("../../../subscribers/storefront-revalidation").default
  enqueue.mockRejectedValueOnce(new Error("private transport detail"))
  await expect(subscriber({ event: { name: "product.updated", data: { id: "prod_a" } }, container })).rejects.toThrow("Catalog revalidation enqueue failed")
  expect(logger.warn).toHaveBeenCalledWith("[catalog-revalidation] enqueue failed")
})
