import { createHash } from "crypto"
import sharp from "sharp"
import { sniffMediaType } from "../coa/file-type"

// Photo intake for the listing assistant. The type comes from the file's
// first bytes, never from its name or the browser's MIME type. Every photo is
// re-encoded with sharp before it goes anywhere:
// - rotated upright from its EXIF orientation, then ALL metadata dropped
//   (sharp writes none unless asked), so GPS position, camera serial and
//   capture time never reach the store's file storage or the model;
// - resized so the long edge is at most API_LONG_EDGE (1568 px) for the
//   model, which bounds the image tokens per photo (~2,500 at most), and at
//   most GALLERY_LONG_EDGE for the copy that may go into the product gallery;
// - decoded with a pixel limit, so a decompression bomb is refused.

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024
export const MAX_PHOTOS_PER_PRODUCT = 8
export const MAX_PHOTOS_PER_BATCH = 80
export const API_LONG_EDGE = 1568
export const GALLERY_LONG_EDGE = 2048
// Bulk grouping looks at many photos at once; labels stay readable at this size.
export const SCAN_LONG_EDGE = 768
// Lab certificates (COA reader): small print, so the high-resolution models'
// full 2576 px long edge is kept (larger is downscaled by the API anyway).
export const COA_LONG_EDGE = 2576
const MAX_INPUT_PIXELS = 60_000_000
// The Claude API refuses an image over 5 MB, and the limit applies to the
// base64 text, which is 4/3 of the bytes: 3.5 MB of JPEG is ~4.7 MB encoded.
// Every image sent to the model goes through renderPhoto, which stays under it.
export const MAX_API_IMAGE_BYTES = 3_500_000

export type PhotoMediaType = "image/jpeg" | "image/png" | "image/webp" | "image/heic"

export type PhotoCheck =
  | { ok: true; media_type: PhotoMediaType }
  | { ok: false; code: "unsupported_type" | "file_too_large" | "empty_file"; message: string }

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"])

export function sniffPhotoType(buffer: Buffer): PhotoMediaType | null {
  // ISO base media: "....ftyp<brand>"
  if (buffer.length >= 12 && buffer.toString("latin1", 4, 8) === "ftyp") {
    return HEIF_BRANDS.has(buffer.toString("latin1", 8, 12)) ? "image/heic" : null
  }
  const media = sniffMediaType(buffer)
  return media === "image/jpeg" || media === "image/png" || media === "image/webp" ? media : null
}

function mb(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`
}

export function checkPhoto(buffer: Buffer, name = "The photo"): PhotoCheck {
  if (buffer.length === 0) {
    return { ok: false, code: "empty_file", message: `${name} is empty.` }
  }
  const media = sniffPhotoType(buffer)
  if (!media) {
    return { ok: false, code: "unsupported_type", message: `${name} is not a JPEG, PNG, WEBP or HEIC photo.` }
  }
  if (buffer.length > MAX_PHOTO_BYTES) {
    return {
      ok: false,
      code: "file_too_large",
      message: `${name} is ${mb(buffer.length)}; photos can be at most ${mb(MAX_PHOTO_BYTES)}.`,
    }
  }
  return { ok: true, media_type: media }
}

export class PhotoProcessingError extends Error {
  code: "heic_unsupported" | "unreadable"
  constructor(code: "heic_unsupported" | "unreadable", message: string) {
    super(message)
    this.name = "PhotoProcessingError"
    this.code = code
  }
}

export type RenderedPhoto = {
  data: Buffer
  media_type: "image/jpeg" | "image/webp"
  width: number
  height: number
  bytes: number
}

export type SharpLike = typeof sharp

function failure(media: PhotoMediaType | "image/gif", name: string): PhotoProcessingError {
  if (media === "image/heic") {
    return new PhotoProcessingError(
      "heic_unsupported",
      `${name} is a HEIC photo this server cannot convert. Export it as JPEG (on an iPhone: Settings > Camera > Formats > Most Compatible) and upload it again.`
    )
  }
  return new PhotoProcessingError("unreadable", `${name} could not be read as an image. It may be damaged.`)
}

/**
 * Upright, metadata-free copy with the long edge at most `longEdge` (never
 * enlarged). JPEG for the model, WEBP for the gallery copy.
 */
export async function renderPhoto(
  buffer: Buffer,
  options: { longEdge: number; format: "jpeg" | "webp"; name?: string },
  lib: SharpLike = sharp
): Promise<RenderedPhoto> {
  const name = options.name ?? "The photo"
  // GIF only reaches here from the COA reader (listing photos are checked
  // with checkPhoto first, which refuses it).
  const media = sniffPhotoType(buffer) ?? (sniffMediaType(buffer) === "image/gif" ? ("image/gif" as const) : null)
  if (!media) {
    throw new PhotoProcessingError("unreadable", `${name} is not a JPEG, PNG, WEBP or HEIC photo.`)
  }
  const encode = async (quality: number) => {
    const pipeline = lib(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
      .rotate()
      .resize({ width: options.longEdge, height: options.longEdge, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
    const out = options.format === "jpeg" ? pipeline.jpeg({ quality, mozjpeg: true }) : pipeline.webp({ quality })
    return out.toBuffer({ resolveWithObject: true })
  }
  try {
    let quality = 82
    let { data, info } = await encode(quality)
    while (options.format === "jpeg" && data.length > MAX_API_IMAGE_BYTES && quality > 50) {
      quality -= 12
      ;({ data, info } = await encode(quality))
    }
    if (options.format === "jpeg" && data.length > MAX_API_IMAGE_BYTES) {
      throw new PhotoProcessingError("unreadable", `${name} is too large to send even after compressing it.`)
    }
    return {
      data,
      media_type: options.format === "jpeg" ? "image/jpeg" : "image/webp",
      width: info.width,
      height: info.height,
      bytes: data.length,
    }
  } catch (error) {
    if (error instanceof PhotoProcessingError) throw error
    throw failure(media, name)
  }
}

export function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex")
}

// ---------------------------------------------------------------------------
// Visual similarity (bulk grouping without reading the label)
// ---------------------------------------------------------------------------

export type VisualSignature = {
  // 64-bit difference hash of the greyscale image, as 16 hex characters.
  dhash: string
  // Average colour of a 3 x 3 grid, RGB, 27 numbers 0..255.
  colour: number[]
}

export async function visualSignature(buffer: Buffer, lib: SharpLike = sharp): Promise<VisualSignature> {
  const base = () => lib(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).rotate()
  const grey = await base().greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer()
  let bits = ""
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      bits += grey[row * 9 + col] < grey[row * 9 + col + 1] ? "1" : "0"
    }
  }
  const dhash = BigInt(`0b${bits}`).toString(16).padStart(16, "0")
  const colour = await base().removeAlpha().resize(3, 3, { fit: "fill" }).raw().toBuffer()
  return { dhash, colour: Array.from(colour.subarray(0, 27)) }
}

export function hammingDistance(a: string, b: string): number {
  let x = BigInt(`0x${a || "0"}`) ^ BigInt(`0x${b || "0"}`)
  let count = 0
  while (x > 0n) {
    count += Number(x & 1n)
    x >>= 1n
  }
  return count
}

/** Mean absolute difference of the colour grids, 0 (same) .. 1. */
export function colourDistance(a: number[], b: number[]): number {
  if (a.length !== b.length || !a.length) {
    return 1
  }
  return a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / (a.length * 255)
}

/** Same scene photographed twice (or the same side of the same package). */
export function looksAlike(a: VisualSignature, b: VisualSignature): boolean {
  return hammingDistance(a.dhash, b.dhash) <= 10 && colourDistance(a.colour, b.colour) <= 0.08
}
