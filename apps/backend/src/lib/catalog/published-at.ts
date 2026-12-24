// The first time a product goes live, the server stamps `metadata.published_at` so "New" counts from publication,
// not from when the draft was created. Pure: the subscriber decides what to write and when. The write touches only that key. A later publish keeps the first date.

export const PUBLISHED_AT_KEY = "published_at"

const PUBLISHED = "published"

/** The metadata patch to write, or null when the product is not live or already has a usable date. */
export function publishedAtPatch(
  product: { status: string; metadata?: Record<string, unknown> | null },
  now: Date
): Record<string, string> | null {
  if (product.status !== PUBLISHED) return null
  const stored = product.metadata?.[PUBLISHED_AT_KEY]
  if (typeof stored === "string" && Number.isFinite(Date.parse(stored))) return null
  return { [PUBLISHED_AT_KEY]: now.toISOString() }
}

/**
 * One-time backfill: a product that was already published before the stamp existed gets its creation date, so its
 * first edit after deploy cannot make it look new. Returns the full metadata to write, or null when nothing is needed.
 */
export function backfillPatch(product: {
  status: string
  created_at?: string | Date | null
  metadata?: Record<string, unknown> | null
}): Record<string, unknown> | null {
  if (product.status !== PUBLISHED || !product.created_at) return null
  const created = new Date(product.created_at)
  if (!Number.isFinite(created.getTime())) return null
  const patch = publishedAtPatch(product, created)
  return patch ? { ...(product.metadata ?? {}), ...patch } : null
}

type ProductRow = {
  id: string
  status: string
  created_at?: string | Date | null
  metadata?: Record<string, unknown> | null
}
type ProductReader = {
  listProducts: (filter: Record<string, unknown>, config?: Record<string, unknown>) => Promise<ProductRow[]>
}
type Raw = { raw(sql: string, bindings?: readonly unknown[]): Promise<any> }

/** Sets the date on a product only if its `published_at` still holds `expected`; true when a row changed. */
export type PublishedAtWriter = (id: string, expected: string | null, iso: string) => Promise<boolean>

// One statement, atomic in Postgres: it replaces ONLY the `published_at` key (jsonb_set keeps every other key as it
// is at that instant) and only while the key still holds the value that was read, so a concurrent metadata edit or a
// concurrent stamp can neither be overwritten nor overwrite. The product module offers no such update.
// A metadata that is SQL NULL, JSON null or any non-object JSON value is treated as an empty object (jsonb_set would
// raise "cannot set path in scalar" on it and block the deploy).
export const STAMP_SQL = `update product
  set metadata = jsonb_set(
    case when jsonb_typeof(metadata) = 'object' then metadata else '{}'::jsonb end,
    '{published_at}', to_jsonb(?::text), true)
  where id = ?
    and deleted_at is null
    and status = 'published'
    and (case when jsonb_typeof(metadata) = 'object' then metadata ->> 'published_at' else null end) is not distinct from ?::text
  returning id`

export function publishedAtWriter(db: Raw): PublishedAtWriter {
  return async (id, expected, iso) => {
    const result = await db.raw(STAMP_SQL, [iso, id, expected])
    const rows = Array.isArray(result) ? result : (result?.rows ?? [])
    return rows.length > 0
  }
}

const storedValue = (p: ProductRow): string | null => {
  const v = p.metadata?.[PUBLISHED_AT_KEY]
  return typeof v === "string" ? v : null
}

/**
 * Writes the publish date for one product with a compare-and-set on the `published_at` key alone (see STAMP_SQL), so no
 * concurrent write to any metadata key is lost and two stampers cannot both win. Returns true only when this call wrote.
 * `dateFor` picks the date (now for the live stamp, the creation date for the backfill).
 */
export async function stampPublishedAt(
  productService: ProductReader,
  write: PublishedAtWriter,
  id: string,
  dateFor: (product: ProductRow) => Date | null
): Promise<boolean> {
  const [product] = await productService.listProducts({ id }, { select: ["id", "status", "created_at", "metadata"] })
  if (!product) return false
  const date = dateFor(product)
  const patch = date ? publishedAtPatch(product, date) : null
  if (!patch) return false
  return write(id, storedValue(product), patch[PUBLISHED_AT_KEY])
}

const creationDate = (p: ProductRow): Date | null => {
  if (!p.created_at) return null
  const d = new Date(p.created_at)
  return Number.isFinite(d.getTime()) ? d : null
}

/** Backfill every published product without a date. Returns counts; writes only when `confirm`. */
export async function backfillAllPublishedAt(
  productService: ProductReader,
  write: PublishedAtWriter,
  confirm: boolean
): Promise<{ seen: number; changed: number; failed: number }> {
  const PAGE = 200
  let skip = 0
  let seen = 0
  let changed = 0
  let failed = 0
  for (;;) {
    const page = await productService.listProducts(
      { status: "published" },
      { select: ["id", "status", "created_at", "metadata"], take: PAGE, skip, order: { id: "ASC" } }
    )
    for (const product of page) {
      seen++
      if (!backfillPatch(product)) continue
      changed++
      if (!confirm) continue
      // One bad row must not stop `db:migrate`; it is counted and the product keeps the creation-date fallback.
      try {
        await stampPublishedAt(productService, write, product.id, creationDate)
      } catch {
        failed++
      }
    }
    if (page.length < PAGE) break
    skip += PAGE
  }
  return { seen, changed, failed }
}
