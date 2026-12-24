/**
 * The real pixel size of a category's band picture (`metadata.hero_image_dimensions`, `{ url, width, height }`, a
 * public category key on the backend allow-list). The size counts only while its `url` names the picture in use, so a
 * replaced picture never borrows an old file's shape. Without a matching record the band assumes the current set's
 * shape: every category picture shipped so far is a 1000 x 1000 square (lanes category-hero-demo-store and
 * category-hero-full-width), so the square default describes them exactly, never a guess for a new file.
 */
export type HeroImageSize = { width: number; height: number }

export const DEFAULT_HERO_IMAGE_SIZE: HeroImageSize = { width: 1000, height: 1000 }

const MAX_SIDE = 10_000

const side = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_SIDE ? value : null

export function heroImageSize(image: string | null | undefined, record: unknown): HeroImageSize | null {
  if (!image || !record || typeof record !== "object" || Array.isArray(record)) return null
  const { url, width, height } = record as Record<string, unknown>
  if (url !== image) return null
  const w = side(width)
  const h = side(height)
  // A picture more than 4:1 or taller than wide is not a band picture the layout is designed for.
  if (!w || !h || w / h > 4 || w < h) return null
  return { width: w, height: h }
}
