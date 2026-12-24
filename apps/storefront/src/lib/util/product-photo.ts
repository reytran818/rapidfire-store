/** Natural cut-out dimensions belong to this exact URL, including after revert. */
export function productPhotoSize(
  url: string,
  metadata?: Record<string, unknown> | null,
): { width: number; height: number } | null {
  const dimensions = metadata?.product_photo_dimensions
  if (!Array.isArray(dimensions)) return null
  for (const value of dimensions) {
    const entry = value as {
      url?: unknown
      width?: unknown
      height?: unknown
    } | null
    if (entry?.url !== url) continue
    const { width, height } = entry
    if (
      typeof width === "number" &&
      Number.isInteger(width) &&
      width > 0 &&
      typeof height === "number" &&
      Number.isInteger(height) &&
      height > 0
    )
      return { width, height }
  }
  return null
}
