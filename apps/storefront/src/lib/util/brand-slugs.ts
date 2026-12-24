// One normalisation for brand slugs. The backend search index lowercases `strain_profile.brands`, and the unknown
// address gate (lib/catalog/slug-gate.ts) answers 404 for any slug that is not exactly `[a-z0-9][a-z0-9-]{0,99}`.
// The storefront therefore produces only that shape, so a brand page link is never one the gate would refuse.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/

export function brandKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const v = raw.trim().toLowerCase()
  return SLUG_RE.test(v) ? v : null
}

export function brandSlugsOf(raw: ReadonlyArray<unknown> | null | undefined): string[] {
  const out: string[] = []
  for (const r of raw ?? []) {
    const k = brandKey(r)
    if (k && !out.includes(k)) out.push(k)
  }
  return out
}

/** Category metadata brand entries with the slug folded by `brandKey`; entries with no servable page are dropped. */
export function brandEntriesOf<T extends { slug: string }>(raw: ReadonlyArray<T> | null | undefined): T[] {
  const out: T[] = []
  for (const r of raw ?? []) {
    const slug = brandKey(r?.slug)
    if (slug && !out.some((o) => o.slug === slug)) out.push({ ...r, slug })
  }
  return out
}
