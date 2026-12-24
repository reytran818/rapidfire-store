import searchIndexRefresh, { config } from "../../../subscribers/search-index-refresh"
import { refreshCatalogNow } from "../catalog"
import { InventoryLevelWorkflowEvents, PricingEvents, ReservationItemWorkflowEvents } from "@medusajs/framework/utils"

jest.mock("../catalog", () => ({ refreshCatalogNow: jest.fn() }))

const refresh = refreshCatalogNow as jest.Mock
const db = { raw: jest.fn() }
const args = { container: { resolve: () => db } } as never

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  refresh.mockResolvedValue(undefined)
})

afterEach(async () => {
  await jest.runAllTimersAsync()
  jest.useRealTimers()
})

it("covers price, inventory and reservation changes", () => {
  expect(config.event).toEqual(expect.arrayContaining([
    PricingEvents.PRICE_LIST_UPDATED, PricingEvents.PRICE_UPDATED,
    InventoryLevelWorkflowEvents.UPDATED, ReservationItemWorkflowEvents.CREATED, ReservationItemWorkflowEvents.UPDATED, ReservationItemWorkflowEvents.DELETED,
  ]))
})

it("coalesces a burst and refreshes within three seconds", async () => {
  await searchIndexRefresh(args)
  await searchIndexRefresh(args)
  await jest.advanceTimersByTimeAsync(2999)
  expect(refresh).not.toHaveBeenCalled()
  await jest.advanceTimersByTimeAsync(1)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ raw: expect.any(Function), calculatePrices: expect.any(Function) }))
})

it("queues changes received during a refresh without overlapping refreshes", async () => {
  let finish!: () => void
  refresh.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  await searchIndexRefresh(args)
  await jest.advanceTimersByTimeAsync(3000)
  expect(refresh).toHaveBeenCalledTimes(1)
  await searchIndexRefresh(args)
  await jest.advanceTimersByTimeAsync(3000)
  expect(refresh).toHaveBeenCalledTimes(1)
  finish()
  await jest.advanceTimersByTimeAsync(3000)
  expect(refresh).toHaveBeenCalledTimes(2)
})

it("recovers after a failed refresh", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {})
  refresh.mockRejectedValueOnce(new Error("unavailable"))
  await searchIndexRefresh(args)
  await jest.advanceTimersByTimeAsync(3000)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("unavailable"))
  await searchIndexRefresh(args)
  await jest.advanceTimersByTimeAsync(3000)
  expect(refresh).toHaveBeenCalledTimes(2)
  warn.mockRestore()
})
