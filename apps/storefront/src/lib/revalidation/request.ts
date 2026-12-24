import { createHash, timingSafeEqual } from "node:crypto"
import { parseChange } from "./catalog"

/** Hashes keep comparison buffers equal in length, including malformed headers. */
export function validSecret(received: string, expected: string | undefined): boolean {
  if (!expected || expected.length < 32 || received.length > 512) return false
  const digest = (value: string) => createHash("sha256").update(value).digest()
  return timingSafeEqual(new Uint8Array(digest(received)), new Uint8Array(digest(expected)))
}

/** Global per-process ceiling. No IPs, cookies or caller identifiers retained. */
export function createRateLimit(limit: number, windowMs: number) {
  let started = -Infinity
  let count = 0
  return (now = Date.now()): boolean => {
    if (now - started >= windowMs) {
      started = now
      count = 0
    }
    count += 1
    return count <= limit
  }
}

export async function readChange(request: Request) {
  const maximum = 65_536
  if (Number(request.headers.get("content-length")) > maximum || !request.body) throw new Error("Invalid body")
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maximum) throw new Error("Body too large")
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel()
  }
  return parseChange(JSON.parse(Buffer.concat(chunks).toString("utf8")))
}
