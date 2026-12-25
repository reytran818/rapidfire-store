import type { LabMetaState, LabState } from "../lab-data/types"
import { purchasableUnits } from "../inventory/low-stock/evaluate"
import type { CatalogIndex } from "../inventory/restock/types"
import { firstInStockAt, historyComplete, newSince, type StockMovement } from "./new-since"

// The read-only product feed for post writers. Pure: the loader gathers facts; this limits their output.
// It carries catalog facts, sellable stock and newness evidence. Lab context is COA status only,
// never permission to quote potency, terpenes, lab identity, test dates or effects.

export type SizeAvailability = {
  variant_id: string
  title: string | null
  /** Whole units that can be bought now (stocked minus reserved, divided by what one unit uses); null = unknown. */
  purchasable_units: number | null
  state: "in_stock" | "out_of_stock" | "no_stock_level" | "not_tracked"
}

/** Sellable units per variant, judged like the Low stock page: reservations count, kits and half-gram pools use required_quantity. */
export function sizeAvailability(index: CatalogIndex): Map<string, { units: number | null; state: SizeAvailability["state"] }> {
  const out = new Map<string, { units: number | null; state: SizeAvailability["state"] }>()
  const rank: Record<SizeAvailability["state"], number> = { in_stock: 0, not_tracked: 0, out_of_stock: 1, no_stock_level: 2 }
  for (const item of index.items) {
    for (const v of item.variants) {
      let next: { units: number | null; state: SizeAvailability["state"] }
      if (v.manage_inventory === false) next = { units: null, state: "not_tracked" }
      else if (item.stocked === null) next = { units: null, state: "no_stock_level" }
      else {
        const units = purchasableUnits(item.stocked - (item.reserved ?? 0), v.required_quantity)
        next = { units, state: units > 0 ? "in_stock" : "out_of_stock" }
      }
      const before = out.get(v.variant_id)
      if (!before) out.set(v.variant_id, next)
      else if (rank[next.state] > rank[before.state]) out.set(v.variant_id, next)
      else if (next.state === "in_stock" && before.state === "in_stock") {
        out.set(v.variant_id, { units: Math.min(before.units ?? 0, next.units ?? 0), state: "in_stock" })
      }
    }
  }
  return out
}

/** True / false when tracked sizes say so; null when nothing is tracked or unknown, so a writer never claims "in stock" on a guess. */
export function inStockOf(sizes: ReadonlyArray<Pick<SizeAvailability, "state">>): boolean | null {
  if (sizes.some((s) => s.state === "in_stock")) return true
  if (sizes.length > 0 && sizes.every((s) => s.state === "out_of_stock")) return false
  return null
}

/** COA status is context only. Post writers receive no lab facts or permission to quote them. */
export type ContentLab = { coa_backed: boolean }

export function labView(input: { state: LabState; meta: Partial<LabMetaState>; coaBacked: boolean }): ContentLab {
  return { coa_backed: input.coaBacked }
}

export type ContentImage = { url: string; alt: string | null }

const altOf = (metadata: Record<string, unknown> | null | undefined): string | null =>
  typeof metadata?.alt === "string" && metadata.alt.trim() ? metadata.alt.trim() : null

export type ContentItem = {
  product_id: string
  handle: string
  title: string
  subtitle: string | null
  description: string | null
  brand: string | null
  categories: string[]
  status: string | null
  created_at: string | null
  published_at: string | null
  first_in_stock_at: string | null
  /** The later of publish and first stock, only when the stock ledger saw the product's whole life. Null = cannot be called new. */
  new_since: string | null
  new_history_complete: boolean
  in_stock: boolean | null
  sizes: SizeAvailability[]
  thumbnail: ContentImage | null
  images: ContentImage[]
  lab: ContentLab
}

export type ContentInput = {
  id: string
  handle: string
  title: string
  subtitle?: string | null
  description?: string | null
  status?: string | null
  /** True only after confirming membership in the store's default sales channel. */
  inStoreChannel?: boolean
  thumbnail?: string | null
  created_at?: string | Date | null
  metadata?: Record<string, unknown> | null
  brand: string | null
  categories: string[]
  images: Array<{ url: string; metadata?: Record<string, unknown> | null }>
  variants: Array<{ id: string; title?: string | null }>
  availability: ReadonlyMap<string, { units: number | null; state: SizeAvailability["state"] }>
  lab: { state: LabState; meta: Partial<LabMetaState>; coaBacked: boolean }
  movements: readonly StockMovement[]
  ledgerStart: string | Date | null
}

const iso = (v: string | Date | null | undefined) => (v ? new Date(v).toISOString() : null)
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null)

export function buildContentItem(input: ContentInput): ContentItem {
  const created = iso(input.created_at)
  const publishedRaw = input.metadata?.published_at
  const published = typeof publishedRaw === "string" && Number.isFinite(Date.parse(publishedRaw)) ? new Date(publishedRaw).toISOString() : null
  const first = firstInStockAt(input.movements, { historyComplete: historyComplete(created, input.ledgerStart, published) })
  const fresh = newSince({ createdAt: created, publishedAt: published, firstInStockAt: first, ledgerStart: input.ledgerStart })
  const sellable = input.status === "published" && input.inStoreChannel === true
  const sizes: SizeAvailability[] = input.variants.map((v) => {
    const a = sellable ? input.availability.get(v.id) : undefined
    return { variant_id: v.id, title: v.title ?? null, purchasable_units: a?.units ?? null, state: a?.state ?? "no_stock_level" }
  })
  const images = input.images.map((img) => ({ url: img.url, alt: altOf(img.metadata) }))
  const thumb = input.thumbnail ? { url: input.thumbnail, alt: images.find((i) => i.url === input.thumbnail)?.alt ?? null } : null
  return {
    product_id: input.id,
    handle: input.handle,
    title: input.title,
    subtitle: text(input.subtitle),
    description: text(input.description),
    brand: input.brand,
    categories: input.categories,
    status: input.status ?? null,
    created_at: created,
    published_at: published,
    first_in_stock_at: first,
    new_since: fresh.new_since,
    new_history_complete: fresh.history_complete,
    in_stock: inStockOf(sizes),
    sizes,
    thumbnail: thumb,
    images,
    lab: labView(input.lab),
  }
}
