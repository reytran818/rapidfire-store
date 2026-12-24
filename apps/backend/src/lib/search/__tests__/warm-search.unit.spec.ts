import warmSearch from "../../../loaders/warm-search"
import { refreshCatalogNow } from "../catalog"
import { getSnapshot } from "../../recommendations/snapshot-store"

jest.mock("../catalog", () => ({ refreshCatalogNow: jest.fn(), warmCatalog: jest.fn() }))
jest.mock("../../recommendations/snapshot-store", () => ({ getSnapshot: jest.fn() }))

const refresh = refreshCatalogNow as jest.Mock
const recommendations = getSnapshot as jest.Mock
const originalArgs = process.argv
const originalMode = process.env.MEDUSA_WORKER_MODE
const originalEnv = process.env.NODE_ENV
const originalWorker = process.env.JEST_WORKER_ID
const logger = { info: jest.fn(), warn: jest.fn() }
const db = { raw: jest.fn() }
const container = { resolve: (key: string) => key === "logger" ? logger : db }

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  process.argv = ["node", "medusa", "start"]
  process.env.NODE_ENV = "development"
  delete process.env.JEST_WORKER_ID
  delete process.env.MEDUSA_WORKER_MODE
  refresh.mockResolvedValue(undefined)
  recommendations.mockResolvedValue(undefined)
})

afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
  process.argv = originalArgs
  for (const [key, value] of Object.entries({ NODE_ENV: originalEnv, JEST_WORKER_ID: originalWorker, MEDUSA_WORKER_MODE: originalMode })) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

it("finishes search warm-up before the server loader returns", async () => {
  let finish!: () => void
  refresh.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  let done = false
  const boot = warmSearch(container as never).then(() => { done = true })
  await Promise.resolve()
  expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ raw: expect.any(Function), calculatePrices: expect.any(Function) }))
  expect(done).toBe(false)
  finish()
  await boot
  expect(done).toBe(true)
  await jest.advanceTimersByTimeAsync(5000)
  expect(recommendations).toHaveBeenCalledWith(container)
})

it.each(["exec", "db:migrate", "db:generate", "user", "build", "unknown-command"])("skips %s commands", async (command) => {
  process.argv = ["node", "medusa", command]
  await warmSearch(container as never)
  await jest.runAllTimersAsync()
  expect(refresh).not.toHaveBeenCalled()
  expect(recommendations).not.toHaveBeenCalled()
})

it("skips dedicated worker processes", async () => {
  process.env.MEDUSA_WORKER_MODE = "worker"
  await warmSearch(container as never)
  await jest.runAllTimersAsync()
  expect(refresh).not.toHaveBeenCalled()
  expect(recommendations).not.toHaveBeenCalled()
})

it("skips test processes", async () => {
  process.env.NODE_ENV = "test"
  await warmSearch(container as never)
  await jest.runAllTimersAsync()
  expect(refresh).not.toHaveBeenCalled()
  expect(recommendations).not.toHaveBeenCalled()
})

it("allows boot and recommendation warm-up after a search refresh failure", async () => {
  refresh.mockRejectedValueOnce(new Error("unavailable"))
  await expect(warmSearch(container as never)).resolves.toBeUndefined()
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("unavailable"))
  await jest.advanceTimersByTimeAsync(5000)
  expect(recommendations).toHaveBeenCalledWith(container)
})

it("allows readiness after five seconds when search refresh never settles", async () => {
  refresh.mockImplementationOnce(() => new Promise<void>(() => {}))
  let done = false
  const boot = warmSearch(container as never).then(() => { done = true })
  await jest.advanceTimersByTimeAsync(4999)
  expect(done).toBe(false)
  await jest.advanceTimersByTimeAsync(1)
  expect(done).toBe(true)
  await boot
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("deadline"))
  await jest.advanceTimersByTimeAsync(5000)
  expect(recommendations).toHaveBeenCalledWith(container)
})

it("handles a late rejection after the startup deadline", async () => {
  let reject!: (error: Error) => void
  refresh.mockImplementationOnce(() => new Promise<void>((_resolve, fail) => { reject = fail }))
  let done = false
  const boot = warmSearch(container as never).then(() => { done = true })
  await jest.advanceTimersByTimeAsync(5000)
  expect(done).toBe(true)
  reject(new Error("late database failure"))
  await boot
  await jest.advanceTimersByTimeAsync(0)
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("late database failure"))
})

it("clears the startup deadline when refresh completes early", async () => {
  await warmSearch(container as never)
  await jest.advanceTimersByTimeAsync(5000)
  expect(logger.warn).not.toHaveBeenCalled()
})
