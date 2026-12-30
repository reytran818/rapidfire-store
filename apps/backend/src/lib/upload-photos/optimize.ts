import sharp from "sharp"
import { MedusaError } from "@medusajs/framework/utils"
import { sniffPhotoType } from "../ai/listing/images"

// Every photo staff add in the admin (POST /admin/uploads: products, categories, ...) is made web-ready before it is
// stored: upright, without camera and location data, no wider than the largest size the shop ever asks for, WEBP.
// Transparency is kept (product cut-outs). Anything that is not a JPEG, PNG or WEBP photo passes through untouched.

/** The largest entry of deviceSizes in apps/storefront/next.config.js: no page ever shows a wider picture. */
export const UPLOAD_WIDTH = 2560
/** Only a safety limit (WEBP ends at 16383): a tall label or info sheet must stay readable. */
export const UPLOAD_HEIGHT = 12_000
const QUALITY = 88
const MAX_INPUT_PIXELS = 60_000_000

export type UploadedFile = { originalname: string; mimetype: string; buffer: Buffer; size: number }

/** An animated PNG says so in a chunk before its first picture data; sharp reports it as an ordinary PNG. */
function isAnimatedPng(buffer: Buffer): boolean {
  const control = buffer.indexOf("acTL", 8, "latin1")
  const data = buffer.indexOf("IDAT", 8, "latin1")
  return control !== -1 && (data === -1 || control < data)
}

/** An AVIF may carry the general HEIF name first and its own among the compatible ones. Browsers show it: leave it. */
function isAvif(buffer: Buffer): boolean {
  return buffer.toString("latin1", 4, 8) === "ftyp" && buffer.subarray(8, Math.min(buffer.readUInt32BE(0), 256)).includes("avif")
}

/**
 * Not one of the photo types we make web-ready. A file that SAYS it is a picture must still be a readable one (a text
 * file called x.jpg would otherwise be stored and shown as a broken photo). PDFs, CSVs and the like never say so.
 */
export async function assertClaimedImageReadable(file: UploadedFile): Promise<void> {
  if (sniffPhotoType(file.buffer)) return
  if (claimsImage(file) && !(await isReadableImage(file.buffer))) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${file.originalname} is not a picture we can read, even though its name or type says it is. Upload a JPEG, PNG or WEBP photo instead.`
    )
  }
}

async function isReadableImage(buffer: Buffer): Promise<boolean> {
  // A BMP is a real picture that sharp cannot open: "BM", four zero bytes, where the pixels start, a known header size.
  if (buffer.length > 26 && buffer.toString("latin1", 0, 2) === "BM" && buffer.readUInt32LE(6) === 0 &&
    buffer.readUInt32LE(10) < buffer.length && [12, 40, 52, 56, 64, 108, 124].includes(buffer.readUInt32LE(14))) return true
  try {
    const meta = await sharp(buffer, { limitInputPixels: false }).metadata()
    return !!meta.format && (meta.width ?? 0) > 0 && (meta.height ?? 0) > 0
  } catch {
    return false
  }
}

const JPEG_END = Buffer.from([0xff, 0xd9])

let last: Promise<unknown> = Promise.resolve()

/**
 * Resolves to the web-ready file, or to the same object when there is nothing to improve. One photo at a time in the
 * whole process: a large one takes hundreds of MB, and several at once would make the process restart under shoppers.
 */
export function optimizeUpload(file: UploadedFile): Promise<UploadedFile> {
  const result = last.then(() => optimize(file))
  last = result.catch(() => undefined)
  return result
}

const IMAGE_EXTENSION = /\.(jpe?g|jfif|png|webp|gif|heic|heif|avif|bmp|tiff?)$/i

/** The name or the declared type says "picture" (SVG is text, and stays out of this). */
function claimsImage(file: UploadedFile): boolean {
  const name = file.originalname ?? ""
  const mime = (file.mimetype ?? "").toLowerCase()
  if (/\.svgz?$/i.test(name) || mime.startsWith("image/svg")) return false
  return IMAGE_EXTENSION.test(name) || mime.startsWith("image/")
}

async function optimize(file: UploadedFile): Promise<UploadedFile> {
  const type = sniffPhotoType(file.buffer)
  if (!type) {
    await assertClaimedImageReadable(file)
    return file
  }
  if (type === "image/heic") {
    if (isAvif(file.buffer)) return file
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${file.originalname} is a HEIC photo, which browsers cannot show. Save it as JPEG and upload it again (on an iPhone: Settings > Camera > Formats > Most Compatible).`
    )
  }
  if (type === "image/png" && isAnimatedPng(file.buffer)) return file
  let data: Buffer
  let tooLarge = false
  try {
    const meta = await sharp(file.buffer, { limitInputPixels: false }).metadata()
    tooLarge = (meta.width ?? 0) * (meta.height ?? 0) > MAX_INPUT_PIXELS
    // A moving picture would lose all but its first frame.
    if ((meta.pages ?? 1) > 1) return file
    const webReady = (input: Buffer, failOn: "error" | "warning") =>
      sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn })
        .rotate()
        .resize({ width: UPLOAD_WIDTH, height: UPLOAD_HEIGHT, fit: "inside", withoutEnlargement: true })
        .webp({ quality: QUALITY, smartSubsample: true })
        .toBuffer()
    data = await webReady(file.buffer, "error").catch((error) => {
      // Some cameras and apps leave out the end mark, which every browser forgives. Then only the mark is added, and
      // any other damage (`warning` is the strictest level) still counts.
      if (type !== "image/jpeg" || tooLarge) throw error
      return webReady(Buffer.concat([file.buffer, JPEG_END]), "warning")
    })
    // Already a small, clean web picture: compressing it again would only cost quality.
    const clean = !meta.exif && !meta.xmp && !meta.iptc && (meta.orientation ?? 1) === 1
    const fits = (meta.width ?? 0) <= UPLOAD_WIDTH && (meta.height ?? 0) <= UPLOAD_HEIGHT
    if (type === "image/webp" && clean && fits && data.length > file.buffer.length * 0.8) return file
  } catch {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      tooLarge
        ? `${file.originalname} has too many pixels. Make it smaller (under 60 megapixels, for example 7000 x 7000) and upload it again.`
        : `${file.originalname} could not be read as a photo. It may be damaged; save it again as JPEG and upload that.`
    )
  }
  return {
    ...file,
    originalname: `${file.originalname.replace(/\.[^./\\]+$/, "") || "photo"}.webp`,
    mimetype: "image/webp",
    buffer: data,
    size: data.length,
  }
}
