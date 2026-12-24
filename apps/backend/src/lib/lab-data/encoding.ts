import { gunzipSync } from "node:zlib"

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024

export type UploadEncoding = "plain" | "base64" | "gzip+base64"

export class UploadDecodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UploadDecodeError"
  }
}

// The request body is JSON (the framework's default 100 kb limit applies and
// a per-route limit cannot be set from a route file), so large CSVs are sent
// gzip-compressed and spreadsheets as base64.
export function decodeUpload(content: string, encoding: UploadEncoding): Buffer {
  try {
    if (encoding === "plain") {
      return Buffer.from(content, "utf8")
    }
    const raw = Buffer.from(content, "base64")
    if (encoding === "base64") {
      if (raw.length > MAX_UPLOAD_BYTES) {
        throw new UploadDecodeError("The file is larger than 5 MB.")
      }
      return raw
    }
    return gunzipSync(raw, { maxOutputLength: MAX_UPLOAD_BYTES })
  } catch (error) {
    if (error instanceof UploadDecodeError) {
      throw error
    }
    throw new UploadDecodeError(
      `The upload could not be decoded (${(error as Error).message}).`
    )
  }
}

// Excel on Windows saves "CSV (Comma delimited)" as Windows-1252, not UTF-8.
export function bufferToText(buffer: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer)
  } catch {
    return new TextDecoder("windows-1252").decode(buffer)
  }
}

export function looksLikeXlsx(buffer: Buffer): boolean {
  // .xlsx is a zip archive.
  return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b
}
