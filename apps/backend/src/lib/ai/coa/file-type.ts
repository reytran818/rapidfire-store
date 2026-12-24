// What the COA reader accepts. The type comes from the file's first bytes,
// never from its name or the browser's MIME type.

export const MAX_PDF_BYTES = 20 * 1024 * 1024
// A certificate image is never sent as uploaded: it is re-encoded (upright,
// metadata such as GPS dropped, at most 2576 px, JPEG under 3.5 MB so its
// base64 stays under the API's 5 MB image limit) before it is stored or sent;
// see renderPhoto in src/lib/ai/listing/images.ts. The upload limit is the
// same as for listing photos. A PDF is sent as is: 20 MB is ~27 MB of base64,
// under the API's 32 MB request limit.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

export type CoaMediaType = "application/pdf" | "image/png" | "image/jpeg" | "image/webp" | "image/gif"

export type FileCheck =
  | { ok: true; media_type: CoaMediaType; kind: "pdf" | "image" }
  | { ok: false; code: "unsupported_type" | "file_too_large" | "empty_file"; message: string }

function startsWith(buffer: Buffer, bytes: number[], offset = 0): boolean {
  if (buffer.length < offset + bytes.length) {
    return false
  }
  return bytes.every((byte, index) => buffer[offset + index] === byte)
}

export function sniffMediaType(buffer: Buffer): CoaMediaType | null {
  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "application/pdf" // %PDF-
  }
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png"
  }
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return "image/jpeg"
  }
  if (startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp" // RIFF....WEBP
  }
  if (startsWith(buffer, [0x47, 0x49, 0x46, 0x38])) {
    return "image/gif"
  }
  return null
}

// Rough page count for the budget reservation only: counts page objects in
// the raw PDF. Compressed object streams can hide them, so fall back to the
// file size. Never used for anything shown as fact.
export function estimatePdfPages(buffer: Buffer): number {
  const text = buffer.toString("latin1")
  const count = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length
  if (count > 0) {
    return Math.min(count, 600)
  }
  return Math.min(600, Math.max(1, Math.ceil(buffer.length / (150 * 1024))))
}

function mb(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`
}

export function checkCoaFile(buffer: Buffer): FileCheck {
  if (buffer.length === 0) {
    return { ok: false, code: "empty_file", message: "The file is empty." }
  }
  const media = sniffMediaType(buffer)
  if (!media) {
    return {
      ok: false,
      code: "unsupported_type",
      message: "Upload the certificate as a PDF or an image (PNG, JPEG, WEBP or GIF).",
    }
  }
  if (media === "application/pdf") {
    if (buffer.length > MAX_PDF_BYTES) {
      return {
        ok: false,
        code: "file_too_large",
        message: `The PDF is ${mb(buffer.length)}; the limit is ${mb(MAX_PDF_BYTES)}. Save only the certificate pages and try again.`,
      }
    }
    return { ok: true, media_type: media, kind: "pdf" }
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      code: "file_too_large",
      message: `The image is ${mb(buffer.length)}; images can be at most ${mb(MAX_IMAGE_BYTES)}. Upload the PDF instead, or a smaller photo.`,
    }
  }
  return { ok: true, media_type: media, kind: "image" }
}
