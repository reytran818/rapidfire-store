import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import {
  checkPhoto,
  GALLERY_LONG_EDGE,
  MAX_PHOTOS_PER_BATCH,
  PhotoProcessingError,
  renderPhoto,
  sha256,
  visualSignature,
  type VisualSignature,
} from "../../lib/ai/listing/images"
import { deleteUpload, isProtectedFile } from "../../lib/ai/uploads"
import { fileModule, publicFileUrl } from "./shared"

// Turns uploaded photos (POST /admin/uploads) into the listing assistant's
// working copies: upright, metadata stripped (no GPS or camera data), at most
// 2048 px, WEBP, stored through Medusa's File module. The original upload is
// deleted whatever the outcome (copy stored, refused, unreadable, a HEIC this
// server cannot decode), so the location data in a phone photo is never kept.
// Two exceptions: an id that was not found (nothing to delete), and a file
// that is already in use (a product image or one of this feature's copies),
// which is refused and left alone. No AI is involved, so this works with AI
// switched off.

export type PreparePhotosInput = {
  files: Array<{ file_id: string; file_name?: string | null }>
}

export type PreparedPhoto =
  | {
      ok: true
      photo_id: string
      url: string | null
      file_name: string
      width: number
      height: number
      bytes: number
      sha256: string
      signature: VisualSignature
    }
  | { ok: false; file_id: string; file_name: string; code: string; message: string }

export const prepareListingPhotoFilesStep = createStep(
  "prepare-listing-photo-files",
  async (input: PreparePhotosInput, { container }) => {
    if (!input.files.length) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Upload at least one photo.")
    }
    if (input.files.length > MAX_PHOTOS_PER_BATCH) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `At most ${MAX_PHOTOS_PER_BATCH} photos can be prepared at once.`
      )
    }
    const files = fileModule(container)
    const results: PreparedPhoto[] = []
    const created: string[] = []
    for (const entry of input.files) {
      const fileName = (entry.file_name ?? "").trim().slice(0, 200) || entry.file_id
      const fail = (code: string, message: string) => results.push({ ok: false, file_id: entry.file_id, file_name: fileName, code, message })
      const stored = await files.retrieveFile(entry.file_id).catch(() => null)
      if (!stored) {
        fail("not_found", `${fileName} was not found. Upload it again.`)
        continue
      }
      if (await isProtectedFile(container, entry.file_id)) {
        fail("in_use", `${fileName} is already a product or listing photo. Upload the original photo instead.`)
        continue
      }
      try {
        const buffer = await files.getAsBuffer(entry.file_id)
        const check = checkPhoto(buffer, fileName)
        if (!check.ok) {
          fail(check.code, check.message)
          continue
        }
        const gallery = await renderPhoto(buffer, { longEdge: GALLERY_LONG_EDGE, format: "webp", name: fileName })
        const signature = await visualSignature(gallery.data)
        const digest = sha256(gallery.data)
        const saved = await files.createFiles({
          filename: `listing-photo-${digest.slice(0, 16)}.webp`,
          mimeType: "image/webp",
          content: gallery.data.toString("base64"),
          access: "public",
        })
        created.push(saved.id)
        results.push({
          ok: true,
          photo_id: saved.id,
          url: publicFileUrl(saved.url),
          file_name: fileName,
          width: gallery.width,
          height: gallery.height,
          bytes: gallery.bytes,
          sha256: digest,
          signature,
        })
      } catch (error) {
        if (error instanceof PhotoProcessingError) {
          fail(error.code, error.message)
        } else {
          fail("internal_error", `${fileName} could not be prepared. Upload it again.`)
        }
      } finally {
        // Every outcome, success or not: the original (with its GPS data) goes.
        await deleteUpload(container, entry.file_id)
      }
    }
    return new StepResponse(results, created)
  },
  async (created, { container }) => {
    if (created?.length) {
      await fileModule(container).deleteFiles(created).catch(() => undefined)
    }
  }
)

export const prepareListingPhotosWorkflow = createWorkflow(
  "prepare-listing-photos",
  (input: PreparePhotosInput) => {
    const photos = prepareListingPhotoFilesStep(input)
    return new WorkflowResponse(photos)
  }
)
