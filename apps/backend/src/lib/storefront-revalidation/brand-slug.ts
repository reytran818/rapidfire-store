// The storefront serves brand pages only at `[a-z0-9][a-z0-9-]{0,99}` (the search index lowercases
// `strain_profile.brands`, and the unknown address gate refuses any other shape). The purge must name the same
// URL, so a stored brand is trimmed and lowercased here. A brand of another shape has no page: it is dropped.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/

export function brandSlug(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const v = raw.trim().toLowerCase()
  return SLUG_RE.test(v) ? v : null
}

/** Splits stored brands into servable slugs and the raw values that have no page (for staff to fix). */
export function splitBrands(raw: ReadonlyArray<unknown> | null | undefined): { slugs: string[]; dropped: string[] } {
  const slugs: string[] = []
  const dropped: string[] = []
  for (const r of raw ?? []) {
    const k = brandSlug(r)
    if (k) { if (!slugs.includes(k)) slugs.push(k) } else if (typeof r === "string" && r.trim()) dropped.push(r)
  }
  return { slugs, dropped }
}
