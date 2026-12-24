jest.mock("../queue", () => ({
  REVALIDATION_QUEUE: "storefrontRevalidationQueue",
  createDeliveryQueue: jest.fn(() => ({ ready: jest.fn(), start: jest.fn(), close: jest.fn() })),
}))
import loader, { configureDeliveryQueue } from "../start"
import { createDeliveryQueue } from "../queue"

const previous = { ...process.env }
beforeEach(() => {
  jest.clearAllMocks()
  process.env.REVALIDATE_SECRET = "test-secret-with-at-least-thirty-two-characters"
  process.env.STOREFRONT_REVALIDATE_URL = "https://example.com/api/revalidate"
  process.env.REDIS_URL = "redis://127.0.0.1:12990/3"
})
afterEach(() => { process.env = { ...previous } })
const container = { register: jest.fn(), hasRegistration: jest.fn(() => false), resolve: () => ({ warn: jest.fn() }) }

it("requires durable Redis when delivery is enabled", async () => {
  delete process.env.REDIS_URL
  await expect(loader(container as never)).rejects.toThrow("REDIS_URL is required for storefront revalidation")
  expect(createDeliveryQueue).not.toHaveBeenCalled()
})

it("starts a dedicated worker in shared mode and only a producer in server mode", async () => {
  for (const mode of ["shared", "server"]) {
    process.env.MEDUSA_WORKER_MODE = mode
    await loader(container as never)
    const queue = jest.mocked(createDeliveryQueue).mock.results[jest.mocked(createDeliveryQueue).mock.results.length - 1].value
    expect(queue.ready).toHaveBeenCalled()
    expect(queue.start).toHaveBeenCalledTimes(mode === "shared" ? 1 : 0)
    expect(container.register).toHaveBeenCalledWith("storefrontRevalidationQueue", expect.objectContaining({ lifetime: "SINGLETON", dispose: expect.any(Function) }))
  }
})

it("keeps delivery dormant when configuration is absent", async () => {
  delete process.env.REVALIDATE_SECRET
  await loader(container as never)
  expect(createDeliveryQueue).not.toHaveBeenCalled()
})

it("registers the producer before any delivery worker starts", () => {
  const queue = configureDeliveryQueue(container as never)
  expect(container.register).toHaveBeenCalled()
  expect(queue!.start).not.toHaveBeenCalled()
})
