import type {
  CreateFileDTO,
  ExecArgs,
  FileDTO,
  IFileModuleService,
  IEventBusModuleService,
  ILockingModule,
  IProductModuleService,
} from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules, ProductStatus } from "@medusajs/framework/utils"
import StudioPhotoModuleService from "../modules/studio-photo/service"
import { STUDIO_PHOTO_MODULE } from "../modules/studio-photo"
import { parse } from "csv-parse/sync"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import {
  applyPhotoEntries,
  imageFileName,
  readPhotoState,
  requireHandlePlaceholders,
  revertPhotoEntries,
  selectionReason,
  validateAlpha,
  type ManifestRow,
  type PhotoEntry,
  type PhotoProduct,
  type PhotoState,
  type PhotoUpdate,
  type PhotoUpload,
} from "./apply-studio-photos-rules"

// medusa exec ./src/scripts/apply-studio-photos.ts -- --manifest <apply-final.csv>
// Add --confirm to write, --include-needs-review for an authorised preview.
// medusa exec ./src/scripts/apply-studio-photos.ts -- --revert --confirm
// Back up the target database before writing. Originals and their files are never deleted.

export type PhotoOptions = {
  confirm: boolean
  revert: boolean
  includeNeedsReview: boolean
  matchByHandle: boolean
  manifest?: string
  recipe?: string
  /** Name the target database must have (current_database()); required with --confirm. */
  expectDatabase?: string
  /** A published product handle the target catalog must hold. */
  expectHandle?: string
}

export function parsePhotoOptions(args: string[]): PhotoOptions {
  const options: PhotoOptions = {
    confirm: false,
    revert: false,
    includeNeedsReview: false,
    matchByHandle: false,
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--") continue
    if (arg === "--confirm") options.confirm = true
    else if (arg === "--revert") options.revert = true
    else if (arg === "--match-by-handle") options.matchByHandle = true
    else if (arg === "--include-needs-review") options.includeNeedsReview = true
    else if (arg === "--manifest" || arg === "--recipe" || arg === "--expect-database" || arg === "--expect-handle") {
      const value = args[++i]
      if (!value || value.startsWith("--")) throw new Error("argument_invalid")
      if (arg === "--manifest") options.manifest = value
      else if (arg === "--expect-database") {
        if (!/^[A-Za-z0-9_-]{1,63}$/.test(value)) throw new Error("argument_invalid")
        options.expectDatabase = value
      } else if (arg === "--expect-handle") {
        if (!/^[a-z0-9][a-z0-9-]{0,199}$/.test(value)) throw new Error("argument_invalid")
        options.expectHandle = value
      } else {
        if (!/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error("argument_invalid")
        options.recipe = value
      }
    } else throw new Error("argument_invalid")
  }
  if (!options.revert && !options.manifest) throw new Error("manifest_required")
  return options
}

/** Medusa's argument parser consumes unknown flags; recover only this script's raw tail. */
export function photoScriptArgs(args: string[], argv = process.argv): string[] {
  const execIndex = argv.indexOf("exec")
  if (
    execIndex >= 0 &&
    argv[execIndex + 1]?.endsWith("apply-studio-photos.ts")
  ) {
    return argv.slice(execIndex + 2).filter((arg) => arg !== "--")
  }
  return args
}

export type PhotoCounts = {
  applied: number
  would_apply: number
  skipped: Record<string, number>
  unchanged: number
  missing_file: number
}

export type PhotoServices = {
  products: {
    isPublished: (id: string) => Promise<boolean>
    listProducts: (
      filters: Record<string, unknown>,
      config: {
        skip: number
        take: number
        relations: string[]
        order: { id: "ASC" }
      },
    ) => Promise<PhotoProduct[]>
  }
  ledger: {
    getState: (product: PhotoProduct) => Promise<PhotoState | null>
    compareAndSet: (snapshot: PhotoProduct, update: PhotoUpdate) => Promise<boolean>
  }
  files: {
    createFiles: (file: CreateFileDTO) => Promise<FileDTO>
    deleteFiles: (ids: string[]) => Promise<void>
    /**
     * Optional: whether a recorded upload may be reused by this run. A destination that cannot
     * serve another store's URLs (the demo image store) refuses the rest before reuse.
     */
    acceptsReuse?: (entry: PhotoUpload) => boolean
  }
}

const digestPattern = /^[a-f0-9]{64}$/
const pngMasterChunks = new Set(["IHDR", "PLTE", "IDAT", "tRNS", "iCCP", "sRGB", "gAMA", "cHRM", "pHYs", "sBIT"])
const webpMasterChunks = new Set(["VP8X", "ICCP", "VP8L"])
type ApprovedRow = ManifestRow & {
  products: string
  master_webp_sha256: string
  master_png_sha256: string
  approvedHandles: Set<string>
}

async function loadManifest(options: PhotoOptions) {
  let rows: Omit<ApprovedRow, "approvedHandles">[]
  try {
    rows = parse(await fs.readFile(options.manifest!, "utf8"), {
      columns: true,
      bom: true,
      skip_empty_lines: true,
    })
  } catch {
    throw new Error("manifest_unreadable")
  }
  const byName = new Map<string, ApprovedRow>()
  const byHandle = new Map<string, ApprovedRow[]>()
  for (const row of rows) {
    if (
      !row.file ||
      path.basename(row.file) !== row.file ||
      !digestPattern.test(row.source_sha256) ||
      !digestPattern.test(row.master_webp_sha256) ||
      !digestPattern.test(row.master_png_sha256) ||
      typeof row.products !== "string" ||
      typeof row.status !== "string" ||
      typeof row.reasons !== "string"
    )
      throw new Error("manifest_invalid")
    const approvedHandles = new Set(row.products.split("|").map((handle) => handle.trim()).filter(Boolean))
    if (!approvedHandles.size) throw new Error("manifest_invalid")
    if (byName.has(row.file)) throw new Error("manifest_ambiguous")
    const approved = { ...row, approvedHandles }
    byName.set(row.file, approved)
    for (const handle of approvedHandles) byHandle.set(handle, [...(byHandle.get(handle) ?? []), approved])
  }
  return { byName, byHandle, assetDir: await manifestAssetDir(options) }
}

/** The approved masters' folder: assets/<recipe> beside the manifest. */
export async function manifestAssetDir(options: PhotoOptions): Promise<string | null> {
  const assets = path.join(
    path.dirname(path.resolve(options.manifest!)),
    "assets",
  )
  let recipes: string[]
  try {
    recipes = (await fs.readdir(assets, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch {
    recipes = []
  }
  const recipe =
    options.recipe ?? (recipes.length === 1 ? recipes[0] : undefined)
  if (recipes.length > 1 && !options.recipe) throw new Error("recipe_required")
  return recipe ? path.join(assets, recipe) : null
}

/** The approved master the switch uploads for a source: WebP first, else PNG. */
export async function cutoutFile(assetDir: string | null, sourceSha: string) {
  if (!assetDir) return null
  // Intentionally enumerate only cut-out suffixes. Background variants are never opened.
  for (const extension of ["webp", "png"] as const) {
    const name = `${sourceSha}.cutout.${extension}`
    try {
      const data = await fs.readFile(path.join(assetDir, name))
      return {
        extension,
        data,
        mimeType: `image/${extension}`,
        digest: createHash("sha256").update(data).digest("hex"),
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error("cutout_unreadable")
    }
  }
  return null
}

// Approved masters already have their orientation applied. Keep their exact bytes,
// allowing only image and color chunks so no source metadata accompanies the upload.
function hasOnlyImageChunks(data: Buffer, format: "png" | "webp"): boolean {
  if (format === "png") {
    if (data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return false
    for (let offset = 8; offset + 12 <= data.length;) {
      const size = data.readUInt32BE(offset)
      const kind = data.toString("latin1", offset + 4, offset + 8)
      offset += 12 + size
      if (kind === "IEND") return size === 0 && offset === data.length
      if (!pngMasterChunks.has(kind)) return false
    }
    return false
  }
  if (data.length < 12 || data.toString("latin1", 0, 4) !== "RIFF" ||
    data.toString("latin1", 8, 12) !== "WEBP" || data.readUInt32LE(4) + 8 !== data.length) return false
  let offset = 12
  while (offset + 8 <= data.length) {
    if (!webpMasterChunks.has(data.toString("latin1", offset, offset + 4))) return false
    const size = data.readUInt32LE(offset + 4)
    offset += 8 + size + (size % 2)
  }
  return offset === data.length
}

/** Counts are photo URLs per product, deduplicating the thumbnail and gallery references. */
export async function runPhotoSwitch(
  services: PhotoServices,
  options: PhotoOptions,
): Promise<PhotoCounts> {
  const counts: PhotoCounts = {
    applied: 0,
    would_apply: 0,
    skipped: {},
    unchanged: 0,
    missing_file: 0,
  }
  const skip = (reason: string) => {
    counts.skipped[reason] = (counts.skipped[reason] ?? 0) + 1
  }
  const manifest = options.revert ? null : await loadManifest(options)
  const products: PhotoProduct[] = []
  for (let offset = 0; ; offset += 100) {
    const page = await services.products.listProducts(
      {},
      { skip: offset, take: 100, relations: ["images"], order: { id: "ASC" } },
    )
    products.push(
      ...page.map((p) => ({
        ...p,
        images: [...p.images].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0)),
      })),
    )
    if (page.length < 100) break
  }
  for (const product of products) product.photoState = await services.ledger.getState(product)
  // Preflight every matched product before opening or uploading any asset.
  if (options.matchByHandle && !options.revert) {
    for (const product of products) {
      if (manifest!.byHandle.has(product.handle ?? "")) requireHandlePlaceholders(product)
    }
  }
  const uploads = new Map<string, PhotoUpload>()
  for (const product of products) {
    for (const entry of readPhotoState(product)?.uploads ?? []) {
      uploads.set(`${entry.source_sha256}:${entry.cutout_sha256}`, entry)
    }
  }
  for (const product of products) {
    if (options.revert) {
      const update = revertPhotoEntries(product)
      if (!update) {
        counts.unchanged++
        continue
      }
      const changed = product.images
        .filter((image, i) => image.url !== update.images[i].url)
        .map((image) => image.url)
      if (product.thumbnail && product.thumbnail !== update.thumbnail)
        changed.push(product.thumbnail)
      const total = new Set(changed).size
      if (options.confirm) {
        if (await services.ledger.compareAndSet(product, update)) counts.applied += total
        else skip("product_changed")
      } else counts.would_apply += total
      continue
    }
    const saved = readPhotoState(product)
    const targets = options.matchByHandle
      ? (manifest!.byHandle.get(product.handle ?? "") ?? [])
          .slice(0, product.images.length)
          .map((row, index) => {
            const image = product.images[index]
            const prior = saved?.active.images[image.id]
            return {
              current: image.url,
              originalUrl: prior?.cutout_url === image.url ? prior.original_url : image.url,
              row,
              imageIds: [image.id],
            }
          })
      : [
          ...product.images.map((image) => {
            const prior = saved?.active.images[image.id]
            return { current: image.url,
              originalUrl: prior?.cutout_url === image.url ? prior.original_url : image.url,
              imageIds: [image.id] as string[] | undefined }
          }),
          ...(product.thumbnail ? [{ current: product.thumbnail,
            originalUrl: saved?.active.thumbnail?.cutout_url === product.thumbnail
              ? saved.active.thumbnail.original_url ?? product.thumbnail : product.thumbnail,
            imageIds: undefined }] : []),
        ].map((target) => {
          const name = imageFileName(target.originalUrl)
          return { ...target, row: name ? manifest!.byName.get(name) : undefined }
        })
    const chosen: PhotoEntry[] = []
    const newUploads: string[] = []
    const seen = new Set<string>()
    const rejected = new Set<string>()
    let checkedPublished = false
    const reject = (current: string, reason: string) => {
      const key = `${current}:${reason}`
      if (rejected.has(key)) return
      rejected.add(key)
      if (reason === "missing_file") counts.missing_file++
      else skip(reason)
    }
    const discardUploads = async () => {
      if (newUploads.length) await services.files.deleteFiles(newUploads)
      for (const [key, entry] of uploads) if (newUploads.includes(entry.file_id)) uploads.delete(key)
    }
    try {
      for (const { current, originalUrl, row, imageIds } of targets) {
        if (!row) {
          reject(current, "filename_unmatched")
          continue
        }
        if (!row.approvedHandles.has(product.handle ?? "")) {
          reject(current, "product_not_approved")
          continue
        }
        const reason = selectionReason(row, options.includeNeedsReview)
        if (reason) {
          reject(current, reason)
          continue
        }
        if (!checkedPublished) {
          if (!(await services.products.isPublished(product.id))) {
            skip("product_not_published")
            break
          }
          checkedPublished = true
        }
        const asset = await cutoutFile(manifest!.assetDir, row.source_sha256)
        if (!asset) {
          reject(current, "missing_file")
          continue
        }
        if (asset.digest !== row[`master_${asset.extension}_sha256`]) {
          reject(current, "master_digest_mismatch")
          continue
        }
        if (!hasOnlyImageChunks(asset.data, asset.extension)) {
          reject(current, "cutout_invalid")
          continue
        }
        let dimensions: { width: number; height: number }
        try {
          dimensions = await validateAlpha(asset.data)
        } catch (error) {
          const reason = (error as Error).message
          reject(current,
            [
              "alpha_missing",
              "alpha_empty",
              "alpha_opaque",
              "corners_opaque",
            ].includes(reason)
              ? reason
              : "cutout_invalid",
          )
          continue
        }
        const key = `${row.source_sha256}:${asset.digest}`
        const prior = saved?.uploads.find((e) => e.source_sha256 === row.source_sha256)
        if (prior && prior.cutout_sha256 !== asset.digest) throw new Error("photo_recipe_changed")
        const owned = saved?.uploads.filter((e) => e.source_sha256 === row.source_sha256 && e.cutout_sha256 === asset.digest) ?? []
        const reusable = owned.find((e) => e.cutout_url === current) ?? owned[owned.length - 1] ?? uploads.get(key)
        if (reusable && services.files.acceptsReuse && !services.files.acceptsReuse(reusable))
          throw new Error("upload_record_incompatible")
        if (current === reusable?.cutout_url) {
          if (!seen.has(current)) counts.unchanged++
          seen.add(current)
          continue
        }
        if (!options.confirm) {
          if (!seen.has(current)) counts.would_apply++
          seen.add(current)
          continue
        }
        let entry: PhotoEntry
        if (reusable) entry = { ...reusable, original_url: originalUrl }
        else {
          try {
            const stored = await services.files.createFiles({
              filename: `studio-${randomUUID()}.cutout.${asset.mimeType.split("/")[1]}`,
              mimeType: asset.mimeType,
              content: asset.data.toString("base64"),
              access: "public",
            })
            if (stored.id) newUploads.push(stored.id)
            if (!stored.id || !stored.url) throw new Error("upload_invalid")
            entry = {
              original_url: originalUrl,
              source_sha256: row.source_sha256,
              cutout_sha256: asset.digest,
              cutout_url: stored.url,
              file_id: stored.id,
              ...dimensions,
            }
            uploads.set(key, entry)
          } catch {
            throw new Error("cutout_upload_failed")
          }
        }
        chosen.push({ ...entry, image_ids: imageIds })
      }
      if (!chosen.length) continue
      const update = applyPhotoEntries(product, chosen, options.matchByHandle)
      if (update) {
        // The snapshot came before the publication read. The locked CAS compares its
        // product revision, so even an unpublish after this read prevents the write.
        const published = await services.products.isPublished(product.id)
        if (published && await services.ledger.compareAndSet(product, update)) {
          counts.applied += options.matchByHandle ? chosen.length : new Set(chosen.map((e) => e.original_url)).size
        } else {
          await discardUploads()
          skip(published && await services.products.isPublished(product.id)
            ? "product_changed" : "product_not_published")
        }
      }
    } catch {
      await discardUploads()
      throw new Error("product_update_failed")
    }
  }
  return counts
}

export type DatabaseFacts = {
  currentDatabase: () => Promise<string>
  publishedCount: () => Promise<number>
  isPublishedHandle: (handle: string) => Promise<boolean>
}

/**
 * Refuses to touch a database other than the one named on the command line. Writes need
 * --expect-database; a given --expect-handle must be a published product there. Returns a
 * reason, or null with a line that names the database and its published count (never a URL
 * or credential).
 */
export async function checkDatabaseIdentity(
  facts: DatabaseFacts,
  options: Pick<PhotoOptions, "confirm" | "expectDatabase" | "expectHandle">,
  required: { handle?: boolean } = {},
): Promise<{ reason: string } | { reason: null; line: string }> {
  if (options.confirm && !options.expectDatabase) return { reason: "expect_database_required" }
  if (required.handle && (!options.expectDatabase || !options.expectHandle)) return { reason: "expect_database_and_handle_required" }
  let name: string
  let count: number
  try {
    name = await facts.currentDatabase()
    count = await facts.publishedCount()
    if (options.expectHandle && !(await facts.isPublishedHandle(options.expectHandle))) return { reason: "expected_handle_missing" }
  } catch {
    return { reason: "database_identity_unreadable" }
  }
  if (options.expectDatabase && name !== options.expectDatabase) return { reason: "database_mismatch" }
  if (count < 1) return { reason: "catalog_empty" }
  return { reason: null, line: `database ${name}: ${count} published products${options.expectHandle ? `, ${options.expectHandle} present` : ""}` }
}

/** Container wiring shared by this script and apply-studio-photos-demo-store.ts. */
export function photoSwitchRuntime(container: ExecArgs["container"]) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const ledger: StudioPhotoModuleService = container.resolve(STUDIO_PHOTO_MODULE)
  const products: IProductModuleService = container.resolve(Modules.PRODUCT)
  const files: IFileModuleService = container.resolve(Modules.FILE)
  const locking: ILockingModule = container.resolve(Modules.LOCKING)
  const events: IEventBusModuleService = container.resolve(Modules.EVENT_BUS)
  const services: PhotoServices = {
    products: {
      listProducts: (_filters, config) => ledger.listCatalog(config),
      isPublished: async (id) => (await products.listProducts(
        { id, status: ProductStatus.PUBLISHED }, { select: ["id"], take: 1 },
      )).length === 1,
    },
    ledger: {
      getState: (product) => ledger.getState(product),
      compareAndSet: async (product, update) => {
        const committed = await ledger.compareAndSet(product, update)
        if (committed) {
          try {
            await events.emit({ name: "product.updated", data: { id: product.id } })
          } catch {
            // The mutation committed. Never delete its upload on an event transport failure.
            logger.warn("photo_update_event_failed: refresh the product search index")
          }
        }
        return committed
      },
    },
    files,
  }
  const withLock = <T>(job: () => Promise<T>) =>
    locking.execute("product-photo-switch", job, { timeout: 30, expire: 1800 })
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  const database: DatabaseFacts = {
    currentDatabase: async () => String((await knex.raw("select current_database() as name")).rows[0].name),
    publishedCount: async () => (await products.listAndCountProducts(
      { status: ProductStatus.PUBLISHED }, { select: ["id"], take: 1 },
    ))[1],
    isPublishedHandle: async (handle) => (await products.listProducts(
      { handle, status: ProductStatus.PUBLISHED }, { select: ["id"], take: 1 },
    )).length === 1,
  }
  return { logger, services, withLock, database }
}

export default async function applyStudioPhotos({ container, args }: ExecArgs) {
  const options = parsePhotoOptions(photoScriptArgs(args))
  const { logger, services, withLock, database } = photoSwitchRuntime(container)
  const identity = await checkDatabaseIdentity(database, options)
  if (identity.reason !== null) {
    logger.error(`${identity.reason}: nothing was changed`)
    process.exitCode = 1
    return
  }
  logger.info(identity.line)
  const counts = await withLock(() => runPhotoSwitch(services, options))
  logger.info(JSON.stringify(counts))
}
