import type { MedusaNextFunction, MedusaRequest, MedusaResponse, MiddlewareRoute } from "@medusajs/framework/http"
import { stored } from "../shop-settings/snapshot"
import { assertClaimedImageReadable, optimizeUpload, type UploadedFile } from "./optimize"
import { warmPhotos } from "./warm"

/**
 * Sent by the lab-certificate reader (the certificate is evidence and stays exactly as it was uploaded) and by the
 * listing assistant (it makes its own copy and deletes this one).
 */
export const KEEP_ORIGINAL_HEADER = "x-keep-original"

// Runs after Medusa's own middleware of the same route, which reads the files into req.files.
export async function optimizeUploadedPhotos(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const files = (req as unknown as { files?: UploadedFile[] }).files
  if (!Array.isArray(files) || !files.length) return next()
  // Whatever else is switched off, a file that says it is a picture must be one (a text file called x.jpg is refused).
  try {
    for (const file of files) await assertClaimedImageReadable(file)
  } catch (error) {
    return next(error)
  }
  if (req.headers[KEEP_ORIGINAL_HEADER]) return next()
  // Staff can turn this off in Admin > Shop settings > Uploaded photos (default on; an unreadable setting means on).
  if (stored<boolean>("photos.web_ready") === false) return next()
  try {
    for (let i = 0; i < files.length; i++) files[i] = await optimizeUpload(files[i])
  } catch (error) {
    return next(error)
  }
  const photo = files.map((file) => file.mimetype === "image/webp")
  const json = res.json.bind(res)
  res.json = ((body: unknown) => {
    const stored = (body as { files?: Array<{ url?: string }> } | null)?.files
    if (res.statusCode < 300 && Array.isArray(stored)) {
      const urls = stored.filter((_, i) => photo[i]).flatMap((file) => (file.url ? [file.url] : []))
      if (urls.length) void warmPhotos(urls, process.env.STOREFRONT_URL)
    }
    return json(body)
  }) as typeof res.json
  return next()
}

export const uploadPhotoRoutes: MiddlewareRoute[] = [
  { method: ["POST"], matcher: "/admin/uploads", middlewares: [optimizeUploadedPhotos] },
]
