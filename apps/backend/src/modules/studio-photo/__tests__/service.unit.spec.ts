import StudioPhotoModuleService from "../service"
import { applyPhotoEntries, type PhotoProduct } from "../../../scripts/apply-studio-photos-rules"

const snapshot: PhotoProduct = { id: "prod_fixture", handle: "fixture", thumbnail: "/original.webp", metadata: {}, updated_at: "2026-10-12T00:00:00Z", photoState: null, images: [{ id: "img_fixture", url: "/original.webp", metadata: { alt: "Jar" }, rank: 0, updated_at: "2026-10-12T00:00:00Z" }] }
const update = applyPhotoEntries(snapshot, [{ original_url: "/original.webp", cutout_url: "/cutout.png", source_sha256: "a".repeat(64), cutout_sha256: "b".repeat(64), file_id: "file_fixture", width: 32, height: 32 }])!

function fixture(current = structuredClone(snapshot)) {
  const execute = jest.fn(async (sql: string) => {
    if (sql.startsWith("select id, handle")) return [current]
    if (sql.startsWith("select id, url")) return current.images
    return []
  })
  const service = Object.create(StudioPhotoModuleService.prototype) as StudioPhotoModuleService
  Object.assign(service, { listStudioPhotoStates: jest.fn(async () => []), createStudioPhotoStates: jest.fn(), deleteStudioPhotoStates: jest.fn() })
  const context = { manager: { execute }, transactionManager: { execute } } as never
  return { service, execute, context }
}
it("locks the parent and all image rows before comparison and writes only changed URLs", async () => {
  const { service, execute, context } = fixture()
  expect(await service.compareAndSet(snapshot, update, context)).toBe(true)
  const queries = execute.mock.calls.map(([sql]) => sql)
  expect(queries[0]).toMatch(/product.*for update$/)
  expect(queries[1]).toMatch(/image.*for update$/)
  expect(queries.indexOf("update image set url = ?, updated_at = clock_timestamp() where id = ? and product_id = ?")).toBeGreaterThan(2)
  expect(queries.filter((q) => q.startsWith("update image"))).toHaveLength(1)
  expect(service.createStudioPhotoStates).toHaveBeenCalledWith({ product_id: snapshot.id, data: update.photoState }, expect.objectContaining(context))
})
it.each(["url", "alt", "thumbnail", "membership", "rank", "revision", "product-metadata", "mvcc"])("does not write or retire rollback state when %s differs", async (kind) => {
  const current = structuredClone(snapshot)
  if (kind === "url") current.images[0].url = "/staff.webp"
  if (kind === "alt") current.images[0].metadata = { alt: "Staff" }
  if (kind === "thumbnail") current.thumbnail = "/staff.webp"
  if (kind === "membership") current.images = []
  if (kind === "rank") current.images[0].rank = 2
  if (kind === "revision") current.images[0].updated_at = "2026-10-12T00:01:00Z"
  if (kind === "product-metadata") current.metadata = { staff: true }
  if (kind === "mvcc") current.revision = "101"
  const { service, execute, context } = fixture(current)
  expect(await service.compareAndSet(snapshot, update, context)).toBe(false)
  expect(execute.mock.calls.some(([sql]) => sql.startsWith("update"))).toBe(false)
  expect(service.createStudioPhotoStates).not.toHaveBeenCalled()
  expect(service.deleteStudioPhotoStates).not.toHaveBeenCalled()
})
