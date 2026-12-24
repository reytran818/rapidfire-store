import assert from "node:assert/strict"
import type { ExecArgs, IProductModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import StudioPhotoModuleService from "../../modules/studio-photo/service"
import { STUDIO_PHOTO_MODULE } from "../../modules/studio-photo"
import { applyPhotoEntries, revertPhotoEntries, type PhotoEntry } from "../apply-studio-photos-rules"

/** Real storage regression check. Only an explicitly selected disposable lane database is allowed. */
export default async function checkStorage({ container }: ExecArgs) {
  const database = new URL(process.env.DATABASE_URL ?? "")
  assert.equal(database.hostname, "127.0.0.1")
  assert.equal(database.pathname, "/rl_photo_switch_transparent_2")
  const products: IProductModuleService = container.resolve(Modules.PRODUCT)
  const ledger: StudioPhotoModuleService = container.resolve(STUDIO_PHOTO_MODULE)
  const product = await products.createProducts({ title: "Photo storage regression fixture", handle: "photo-storage-regression-fixture", status: "draft", thumbnail: "https://example.com/original.webp", metadata: { fixture: true }, images: [{ url: "https://example.com/original.webp", metadata: { alt: "Jar" } }] })
  const snapshot = async () => {
    const catalog = await ledger.listCatalog({ skip: 0, take: 10000 })
    const value = catalog.find((p) => p.id === product.id)!
    assert.ok(value)
    value.photoState = await ledger.getState(value)
    return value
  }
  const entry: PhotoEntry = { original_url: "https://example.com/original.webp", cutout_url: "https://example.com/cutout.png", source_sha256: "a".repeat(64), cutout_sha256: "b".repeat(64), file_id: "file_fixture", width: 32, height: 32 }
  const intercept = ledger as unknown as { createStudioPhotoStates: typeof ledger.createStudioPhotoStates }
  const create = ledger.createStudioPhotoStates.bind(ledger)
  let pendingStaff: Promise<unknown> | undefined
  try {
    const original = await snapshot()
    const change = applyPhotoEntries(original, [entry])!
    assert.equal(await ledger.compareAndSet(original, change), true)
    let current = await snapshot()
    assert.equal(current.images[0].metadata?.alt, "Jar")
    assert.ok(!JSON.stringify(current.metadata).includes("file_fixture"))
    assert.ok(!JSON.stringify(current.metadata).includes(entry.source_sha256))
    assert.equal(current.photoState!.active.images[current.images[0].id].original_url, entry.original_url)
    assert.equal(applyPhotoEntries(current, [entry]), null)
    // A repeated apply after a staff replacement of the same image ID restores B, not A.
    const alias = "https://example.com/alias.webp"
    await products.updateProducts(product.id, { thumbnail: alias, images: [{ id: current.images[0].id, url: alias, metadata: { alt: "Staff jar" } }] })
    current = await snapshot()
    assert.equal(await ledger.compareAndSet(current, applyPhotoEntries(current, [{ ...entry, original_url: alias }])!), true)
    current = await snapshot()
    assert.equal(await ledger.compareAndSet(current, revertPhotoEntries(current)!), true)
    current = await snapshot()
    assert.equal(current.images[0].url, alias)
    assert.equal(current.thumbnail, alias)
    assert.equal(current.images[0].metadata?.alt, "Staff jar")
    // Stale image metadata and thumbnail snapshots cannot overwrite staff changes.
    const stale = await snapshot()
    await products.updateProducts(product.id, { thumbnail: "https://example.com/staff.webp" })
    assert.equal(await ledger.compareAndSet(stale, applyPhotoEntries(stale, [{ ...entry, original_url: alias }])!), false)
    // Inject a failure after the image/product writes. The real transaction rolls them back.
    current = await snapshot()
    intercept.createStudioPhotoStates = async () => { throw new Error("fixture_failure") }
    await assert.rejects(ledger.compareAndSet(current, applyPhotoEntries(current, [{ ...entry, original_url: alias }])!), /fixture_failure/)
    intercept.createStudioPhotoStates = create
    const rolledBack = await snapshot()
    assert.deepEqual(rolledBack, current)
    // A staff write begun during the transaction waits for our row lock, then wins.
    let staffFinished = false
    intercept.createStudioPhotoStates = async (...args) => {
      pendingStaff = products.updateProducts(product.id, { thumbnail: "https://example.com/concurrent.webp" }).then(() => { staffFinished = true })
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(staffFinished, false)
      return await create(...args)
    }
    assert.equal(await ledger.compareAndSet(current, applyPhotoEntries(current, [{ ...entry, original_url: alias }])!), true)
    await pendingStaff
    intercept.createStudioPhotoStates = create
    current = await snapshot()
    assert.equal(current.thumbnail, "https://example.com/concurrent.webp")
    assert.equal(await ledger.compareAndSet(current, revertPhotoEntries(current)!), true)
    current = await snapshot()
    assert.equal(current.thumbnail, "https://example.com/concurrent.webp")
    assert.equal(current.images[0].url, alias)
    assert.equal(revertPhotoEntries(current), null)
    // Staff can deliberately select the same cutout again via an intermediate URL.
    // The old URL equality check must not mistake that staff choice for our mutation.
    assert.equal(await ledger.compareAndSet(current, applyPhotoEntries(current, [{ ...entry, original_url: alias }])!), true)
    current = await snapshot()
    const imageId = current.images[0].id
    await products.updateProducts(product.id, { images: [{ id: imageId, url: alias }] })
    await products.updateProducts(product.id, { images: [{ id: imageId, url: entry.cutout_url }] })
    current = await snapshot()
    assert.equal(revertPhotoEntries(current), null)
    assert.equal(current.images[0].url, entry.cutout_url)
    // The thumbnail has independent ownership, and an alt edit keeps URL rollback usable.
    await products.updateProducts(product.id, { thumbnail: alias, images: [{ id: imageId, url: alias, metadata: { alt: "Jar" } }] })
    current = await snapshot()
    assert.equal(await ledger.compareAndSet(current, applyPhotoEntries(current, [{ ...entry, original_url: alias }])!), true)
    await products.updateProducts(product.id, { thumbnail: alias })
    await products.updateProducts(product.id, { thumbnail: entry.cutout_url })
    await products.updateProducts(product.id, { images: [{ id: imageId, url: entry.cutout_url, metadata: { alt: "Later staff alt" } }] })
    current = await snapshot()
    assert.equal(await ledger.compareAndSet(current, revertPhotoEntries(current)!), true)
    current = await snapshot()
    assert.equal(current.thumbnail, entry.cutout_url)
    assert.equal(current.images[0].url, alias)
    assert.equal(current.images[0].metadata?.alt, "Later staff alt")
    // New gallery members and staff ordering survive revert. Removing an owned
    // image retires its record rather than leaving a reusable ID predecessor.
    const newUrl = "https://example.com/new-member.webp"
    await products.updateProducts(product.id, { images: [{ url: newUrl }, { id: imageId, url: alias, metadata: { alt: "Later staff alt" } }] })
    current = await snapshot()
    assert.equal(await ledger.compareAndSet(current, applyPhotoEntries(current, [{ ...entry, original_url: alias }])!), true)
    current = await snapshot()
    await products.updateProducts(product.id, { images: [...current.images].reverse().map(({ id, url, metadata }) => ({ id, url, metadata })) })
    current = await snapshot()
    const staffOrder = current.images.map((image) => image.id)
    assert.equal(await ledger.compareAndSet(current, revertPhotoEntries(current)!), true)
    current = await snapshot()
    assert.deepEqual(current.images.map((image) => image.id), staffOrder)
    assert.equal(current.images.find((image) => image.id === imageId)!.url, alias)
    assert.equal(current.images.find((image) => image.url === newUrl)!.url, newUrl)
    assert.equal(await ledger.compareAndSet(current, applyPhotoEntries(current, [{ ...entry, original_url: alias }])!), true)
    await products.updateProducts(product.id, { images: current.images.filter((image) => image.id !== imageId).map(({ id, url, metadata }) => ({ id, url, metadata })) })
    current = await snapshot()
    assert.equal(current.images.length, 1)
    assert.equal(revertPhotoEntries(current), null)
    console.log("STUDIO PHOTO STORAGE GREEN: private projection, same-ID reapply, stale snapshot, transaction rollback, concurrent row lock, staff ABA ownership, alt/rank/membership preservation, exact revert")
  } finally {
    intercept.createStudioPhotoStates = create
    if (pendingStaff) await pendingStaff
    const rows = await ledger.listStudioPhotoStates({ product_id: product.id })
    if (rows.length) await ledger.deleteStudioPhotoStates(rows.map((row) => row.id))
    await products.deleteProducts([product.id])
    assert.equal((await ledger.listStudioPhotoStates({ product_id: product.id })).length, 0)
    assert.equal((await products.listProducts({ id: product.id })).length, 0)
    console.log("STUDIO PHOTO FIXTURE REMOVED")
  }
}
