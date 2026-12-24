import RecommendationsModuleService from "../service"
import { modulePersistence } from "../../../lib/recommendations/snapshot-store"
import { row, snapshotOf } from "../../../lib/recommendations/__tests__/fixtures"
import { container } from "@medusajs/framework"
import warmSearch from "../../../loaders/warm-search"

jest.mock("../../../loaders/warm-search", () => ({ __esModule: true, default: jest.fn() }))

it("runs the search loader from the module's application-start hook", async () => {
  const service = Object.create(RecommendationsModuleService.prototype)
  await service.__hooks.onApplicationStart()
  expect(warmSearch).toHaveBeenCalledWith(container)
})

it("atomically replaces the JSON payload without retaining removed keys or array entries", async () => {
  const snapshot = snapshotOf([row("A")])
  const execute = jest.fn().mockResolvedValue([])
  const service = Object.create(RecommendationsModuleService.prototype)
  await service.writeSnapshot_(snapshot, { transactionManager: { execute } })
  const [sql, bindings] = execute.mock.calls[0]
  expect(sql).toMatch(/ON CONFLICT \(id\) DO UPDATE/)
  expect(sql).toMatch(/payload = EXCLUDED.payload/)
  expect(sql).toMatch(/deleted_at = NULL/)
  expect(bindings).toEqual(["current", snapshot.built_at, JSON.stringify(snapshot)])
})

it("reads only the current row and accepts the current snapshot version", async () => {
  const snapshot = snapshotOf([row("A")])
  const service = {
    listRecommendationSnapshots: jest.fn().mockResolvedValue([{ built_at: new Date(snapshot.built_at), payload: snapshot }]),
    writeSnapshot: jest.fn().mockResolvedValue(undefined),
  }
  const persistence = modulePersistence(service)
  expect(await persistence.readBuiltAt()).toBe(snapshot.built_at)
  expect(await persistence.read()).toEqual(snapshot)
  expect(service.listRecommendationSnapshots).toHaveBeenCalledWith({ id: "current" }, { take: 1, select: ["built_at"] })
  await persistence.write(snapshot)
  expect(service.writeSnapshot).toHaveBeenCalledWith(snapshot)
})

it("returns null for absent snapshots and unsupported payload versions", async () => {
  const list = jest.fn().mockResolvedValue([])
  const persistence = modulePersistence({ listRecommendationSnapshots: list, writeSnapshot: jest.fn() })
  expect(await persistence.read()).toBeNull()
  expect(await persistence.readBuiltAt()).toBeNull()
  list.mockResolvedValue([{ payload: { version: 3 } }])
  expect(await persistence.read()).toBeNull()
})
