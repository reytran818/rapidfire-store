import { altMetadata } from "../ai/listing/apply"

// Alt text for product photos, edited by staff. Pure: the route and the workflow call it. The text lives in
// image.metadata.alt (+ alt_source "staff", alt_hash), exactly where the listing assistant writes it and where the
// catalog health report and the publish checklist read it.

export type ImageRow = { id: string; url: string; metadata: Record<string, unknown> | null }
export type AltRequest = { id: string; alt: string | null }
export type AltUpdate = { id: string; metadata: Record<string, unknown>; before: string | null; after: string | null }

export const MAX_ALT_LENGTH = 300

const altOf = (m: Record<string, unknown> | null | undefined): string | null =>
  typeof m?.alt === "string" && m.alt.trim() ? m.alt.trim() : null

/** What staff see: each photo with its current alt text. */
export function describeImages(images: ReadonlyArray<ImageRow>) {
  return images.map((i) => ({
    id: i.id,
    url: i.url,
    alt: altOf(i.metadata),
    alt_source: typeof i.metadata?.alt_source === "string" ? i.metadata.alt_source : null,
  }))
}

/**
 * The metadata writes for a request. An image that is not on the product is an error (never silently skipped); an
 * unchanged alt is left out; an empty or null alt clears the text and its provenance keys, other metadata is kept.
 */
export function planAltUpdates(images: ReadonlyArray<ImageRow>, requests: ReadonlyArray<AltRequest>): AltUpdate[] {
  const byId = new Map(images.map((i) => [i.id, i]))
  const seen = new Set<string>()
  const updates: AltUpdate[] = []
  for (const req of requests) {
    const image = byId.get(req.id)
    if (!image) throw new Error(`Photo ${req.id} is not on this product.`)
    if (seen.has(req.id)) throw new Error(`Photo ${req.id} appears twice.`)
    seen.add(req.id)
    const text = (req.alt ?? "").replace(/\s+/g, " ").trim()
    if (text.length > MAX_ALT_LENGTH) throw new Error(`Alt text is at most ${MAX_ALT_LENGTH} characters.`)
    const before = altOf(image.metadata)
    const after = text || null
    if (before === after) continue
    if (after === null) {
      const { alt: _a, alt_source: _s, alt_hash: _h, ...rest } = image.metadata ?? {}
      updates.push({ id: image.id, metadata: rest, before, after })
    } else {
      updates.push({ id: image.id, metadata: altMetadata({ text: after, drafted: "" }, image.metadata), before, after })
    }
  }
  return updates
}
