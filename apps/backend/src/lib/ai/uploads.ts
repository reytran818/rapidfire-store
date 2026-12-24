import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

// Raw uploads (POST /admin/uploads) that the AI features turn into
// metadata-free copies. The original of a phone photo carries its GPS
// position, so it is deleted whatever happens to it (copy stored, refused,
// unreadable, HEIC this server cannot decode). The one exception is a file
// that is already in use: a product image, or a copy this feature made
// earlier. Passing such an id must never delete it.

export type UploadFiles = {
  retrieveFile: (id: string) => Promise<{ id: string; url?: string | null }>
  getAsBuffer: (id: string) => Promise<Buffer>
  createFiles: (data: {
    filename: string
    mimeType: string
    content: string
    access?: "public" | "private"
  }) => Promise<{ id: string; url: string }>
  deleteFiles: (ids: string[] | string) => Promise<void>
}

export function uploadFiles(container: MedusaContainer): UploadFiles {
  return container.resolve(Modules.FILE) as unknown as UploadFiles
}

// Copies the listing assistant and the COA reader store themselves
// (prepare-photos.ts, coa-extract.ts). File keys end with the stored name.
const OWN_COPY = /(?:^|[/-])(?:listing-photo|coa-image)-[0-9a-f]{16}\.(?:webp|jpe?g)$/i

export function isOwnCopy(fileId: string): boolean {
  return OWN_COPY.test(fileId)
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`)
}

/**
 * True when the file must not be processed or deleted: one of this feature's
 * own stored copies, or the file behind an existing product image (its URL
 * ends with the file key whatever the storage). Fails closed: if the check
 * itself fails, the file counts as in use.
 */
export async function isProtectedFile(container: MedusaContainer, fileId: string): Promise<boolean> {
  if (isOwnCopy(fileId)) {
    return true
  }
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = (await query.graph({
      entity: "product_image",
      fields: ["id"],
      filters: { url: { $like: `%/${escapeLike(fileId)}` } },
      pagination: { skip: 0, take: 1 },
    })) as unknown as { data: Array<{ id: string }> }
    return data.length > 0
  } catch {
    return true
  }
}

/** Deletes a raw upload; a failure is logged, never thrown. */
export async function deleteUpload(container: MedusaContainer, fileId: string): Promise<boolean> {
  try {
    await uploadFiles(container).deleteFiles([fileId])
    return true
  } catch (error) {
    try {
      container
        .resolve(ContainerRegistrationKeys.LOGGER)
        .warn(`Could not delete the original upload ${fileId}: ${(error as Error).message}`)
    } catch {
      // no logger registered (tests)
    }
    return false
  }
}
