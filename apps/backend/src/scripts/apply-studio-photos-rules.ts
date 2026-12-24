import sharp from "sharp"
import { isDeepStrictEqual } from "node:util"

export type ManifestRow = {
  file: string
  products?: string
  source_sha256: string
  status: string
  reasons: string
}

export type PhotoEntry = {
  original_url: string
  image_ids?: string[]
  source_sha256: string
  cutout_sha256: string
  cutout_url: string
  file_id: string
  width: number
  height: number
}

export type PhotoUpload = Omit<PhotoEntry, "original_url" | "image_ids">
export type PhotoMutation = { original_url: string; cutout_url: string }
export type PhotoState = {
  version: 2
  uploads: PhotoUpload[]
  active: {
    images: Record<string, PhotoMutation>
    thumbnail: { original_url: string | null; cutout_url: string } | null
  }
}

export type PhotoProduct = {
  id: string
  handle?: string
  thumbnail?: string | null
  metadata?: Record<string, unknown> | null
  updated_at?: Date | string
  revision?: string
  // Internal script input only. Never a Product or Image DTO field.
  photoState?: PhotoState | null
  images: {
    id: string
    url: string
    metadata?: Record<string, unknown> | null
    rank?: number
    updated_at?: Date | string
    revision?: string
  }[]
}

export function selectionReason(
  row: ManifestRow,
  includeNeedsReview: boolean,
): string | null {
  const reasons = row.reasons.split("|").map((r) => r.trim())
  const forbidden = [
    "matting_trimap_missing",
    "alpha_coverage",
    "matting_timeout",
  ]
  const hardFailure = forbidden.find((reason) => reasons.includes(reason))
  if (hardFailure) return hardFailure
  if (
    row.status === "auto_ok" ||
    (includeNeedsReview && row.status === "needs_review")
  )
    return null
  return row.status === "needs_review"
    ? "needs_review"
    : `status_${row.status || "unknown"}`
}

export function imageFileName(value: string): string | null {
  try {
    const url = new URL(
      value,
      value.startsWith("/") ? "https://example.com" : undefined,
    )
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    return decodeURIComponent(url.pathname.split("/").pop() || "") || null
  } catch {
    return null
  }
}

/** Decode the actual upload bytes, never trust the manifest's alpha scores. */
export async function validateAlpha(
  data: Buffer,
): Promise<{ width: number; height: number }> {
  const photo = sharp(data, { limitInputPixels: 40_000_000 })
  const metadata = await photo.metadata()
  if (!metadata.hasAlpha) throw new Error("alpha_missing")
  const { data: pixels, info } = await photo
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const alphaChannel = info.channels - 1
  let minimum = 255
  let maximum = 0
  for (let i = alphaChannel; i < pixels.length; i += info.channels) {
    minimum = Math.min(minimum, pixels[i])
    maximum = Math.max(maximum, pixels[i])
  }
  if (maximum === 0) throw new Error("alpha_empty")
  if (minimum === 255) throw new Error("alpha_opaque")
  const corners = [
    0,
    info.width - 1,
    (info.height - 1) * info.width,
    info.width * info.height - 1,
  ]
  if (
    corners.some((pixel) => pixels[pixel * info.channels + alphaChannel] !== 0)
  ) {
    throw new Error("corners_opaque")
  }
  return { width: info.width, height: info.height }
}

/** Public bytes contain pixels only, not embedded source records or camera metadata. */
export async function prepareCutout(data: Buffer, mimeType: string) {
  await validateAlpha(data)
  const image = sharp(data, { limitInputPixels: 40_000_000 }).rotate()
  if (mimeType === "image/png") image.png()
  else if (mimeType === "image/webp") image.webp({ lossless: true })
  else throw new Error("cutout_format_invalid")
  const result = await image.toBuffer({ resolveWithObject: true })
  return { data: result.data, width: result.info.width, height: result.info.height }
}

/** Fail closed on corrupt private records. Legacy metadata must be migrated before use. */
export function readPhotoState(product: PhotoProduct): PhotoState | null {
  if (product.metadata?.product_photos != null) throw new Error("photo_metadata_requires_migration")
  const state = product.photoState
  if (state == null) return null
  const validMutation = (value: PhotoMutation) => value &&
    typeof value.original_url === "string" && typeof value.cutout_url === "string"
  if (
    state.version !== 2 || !Array.isArray(state.uploads) ||
    state.uploads.some((e) => !e || typeof e.cutout_url !== "string" ||
      typeof e.file_id !== "string" || !/^[a-f0-9]{64}$/.test(e.source_sha256) ||
      !/^[a-f0-9]{64}$/.test(e.cutout_sha256) || !Number.isInteger(e.width) ||
      e.width <= 0 || !Number.isInteger(e.height) || e.height <= 0) ||
    !state.active || !state.active.images || typeof state.active.images !== "object" || Array.isArray(state.active.images) ||
    Object.values(state.active.images).some((e) => !validMutation(e)) ||
    (state.active.thumbnail !== null && (!state.active.thumbnail ||
      !(state.active.thumbnail.original_url === null || typeof state.active.thumbnail.original_url === "string") ||
      typeof state.active.thumbnail.cutout_url !== "string"))
  ) throw new Error("photo_state_invalid")
  return state
}

export type PhotoUpdate = {
  thumbnail: string | null
  images: PhotoProduct["images"]
  metadata: Record<string, unknown>
  photoState: PhotoState
}

/** Only dimensions for URLs present now are projected to the public Product DTO. */
export function photoMetadata(product: PhotoProduct, state: PhotoState) {
  const current = new Set([...product.images.map((i) => i.url), product.thumbnail])
  const dimensions = [...new Map(state.uploads.filter((e) => current.has(e.cutout_url))
    .map(({ cutout_url, width, height }) => [cutout_url, { url: cutout_url, width, height }])).values()]
  const { product_photos: _legacy, ...metadata } = product.metadata ?? {}
  return { ...metadata, product_photo_dimensions: dimensions }
}

/** One predecessor for each currently owned mutation; upload reuse has no rollback meaning. */
export function applyPhotoEntries(
  product: PhotoProduct,
  chosen: PhotoEntry[],
  matchByHandle = false,
): PhotoUpdate | null {
  if (matchByHandle) requireHandlePlaceholders(product)
  const before = readPhotoState(product)
  const state: PhotoState = structuredClone(before ?? {
    version: 2, uploads: [], active: { images: {}, thumbnail: null },
  })
  const images = product.images.map((image) => {
    const prior = state.active.images[image.id]
    if (prior && prior.cutout_url !== image.url) delete state.active.images[image.id]
    const entry = chosen.find((e) => e.original_url === image.url &&
      (!e.image_ids || e.image_ids.includes(image.id)))
    if (!entry || entry.cutout_url === image.url) return { ...image }
    state.active.images[image.id] = { original_url: prior?.cutout_url === image.url ? prior.original_url : image.url, cutout_url: entry.cutout_url }
    return { ...image, url: entry.cutout_url }
  })
  const currentIds = new Set(product.images.map((i) => i.id))
  for (const id of Object.keys(state.active.images)) {
    if (!currentIds.has(id)) delete state.active.images[id]
  }
  const priorThumbnail = state.active.thumbnail
  if (priorThumbnail && priorThumbnail.cutout_url !== product.thumbnail) state.active.thumbnail = null
  const first = matchByHandle ? chosen.find((e) => e.image_ids?.includes(product.images[0]?.id)) : undefined
  const thumbnailEntry = chosen.find((e) => !e.image_ids && e.original_url === product.thumbnail)
  const thumbnail = first?.cutout_url ?? thumbnailEntry?.cutout_url ?? product.thumbnail ?? null
  if (thumbnail !== (product.thumbnail ?? null)) {
    state.active.thumbnail = { original_url: priorThumbnail && priorThumbnail.cutout_url === product.thumbnail ? priorThumbnail.original_url : product.thumbnail ?? null, cutout_url: thumbnail! }
  }
  const changed = images.some((i, index) => i.url !== product.images[index].url) || thumbnail !== (product.thumbnail ?? null)
  if (!changed) return null
  for (const entry of chosen) {
    if (!state.uploads.some((e) => e.source_sha256 === entry.source_sha256 && e.cutout_sha256 === entry.cutout_sha256 && e.cutout_url === entry.cutout_url && e.file_id === entry.file_id)) {
      const { original_url: _original, image_ids: _ids, ...upload } = entry
      state.uploads.push(upload)
    }
  }
  return { images, thumbnail, photoState: state, metadata: photoMetadata({ ...product, images, thumbnail }, state) }
}

/** Retire every active record, restoring only URLs still owned by that record. */
export function revertPhotoEntries(product: PhotoProduct): PhotoUpdate | null {
  const before = readPhotoState(product)
  if (!before || (!Object.keys(before.active.images).length && !before.active.thumbnail)) return null
  const images = product.images.map((image) => {
    const entry = before.active.images[image.id]
    return { ...image, url: entry?.cutout_url === image.url ? entry.original_url : image.url }
  })
  const thumbnail = before.active.thumbnail && before.active.thumbnail.cutout_url === product.thumbnail
    ? before.active.thumbnail.original_url : product.thumbnail ?? null
  const state: PhotoState = { ...before, active: { images: {}, thumbnail: null } }
  return { images, thumbnail, photoState: state, metadata: photoMetadata({ ...product, images, thumbnail }, state) }
}

/** Compare the full relevant state including alt text, membership, rank and revision (ABA edits). */
export function samePhotoSnapshot(a: PhotoProduct, b: PhotoProduct): boolean {
  const revision = (value?: Date | string) => value ? new Date(value).toISOString() : null
  const project = (p: PhotoProduct) => ({
    id: p.id, handle: p.handle ?? null, thumbnail: p.thumbnail ?? null,
    metadata: p.metadata ?? null, updated_at: revision(p.updated_at), revision: p.revision ?? null, photoState: p.photoState ?? null,
    images: p.images.map((i) => ({ id: i.id, url: i.url, rank: i.rank ?? 0,
      metadata: i.metadata ?? null, updated_at: revision(i.updated_at), revision: i.revision ?? null })).sort((x, y) => x.id.localeCompare(y.id)),
  })
  return isDeepStrictEqual(JSON.parse(JSON.stringify(project(a))), JSON.parse(JSON.stringify(project(b))))
}

export function requireHandlePlaceholders(product: PhotoProduct) {
  const saved = readPhotoState(product)
  for (const image of product.images) {
    const prior = saved?.active.images[image.id]
    const predecessor = prior?.cutout_url === image.url ? prior.original_url : image.url
    if (!predecessor.startsWith("data:")) throw new Error("handle_requires_placeholders")
  }
  const thumbnail = product.thumbnail
  if (thumbnail != null && !thumbnail.startsWith("data:")) {
    const prior = saved?.active.thumbnail
    if (!prior || prior.cutout_url !== thumbnail || !prior.original_url?.startsWith("data:")) {
      throw new Error("handle_requires_placeholders")
    }
  }
}
