import type { GuardedPayment } from "../../modules/cashapp-payment/lib/fulfillment-guard"

export type StrainType = "indica" | "sativa" | "hybrid" | "cbd"

export type SnapshotVariant = {
  id: string
  title: string
  denomination: number | null
  price: number | null
  in_stock: boolean
}

export type SnapshotProduct = {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  /** Product `metadata.unit` ("oz", "unit"), lets the storefront label sizes. */
  unit: string | null
  brand: string | null
  brand_slug: string | null
  strain_type: StrainType | null
  tier: string | null
  category_id: string | null
  category_handle: string | null
  category_name: string | null
  /** Lowest price among in-stock sizes (all sizes when none is in stock). */
  from_price: number | null
  in_stock: boolean
  featured: boolean
  rating: number | null
  variants: SnapshotVariant[]
}

export type CoEntry = {
  id: string
  /** Distinct paid orders containing both products. */
  count: number
  /** Cosine similarity: count / sqrt(orders(a) * orders(b)). */
  score: number
}

export type Snapshot = {
  version: 2
  built_at: string
  currency_code: string
  region_id: string | null
  sales_channel_id: string | null
  /** Published products only, keyed by product id. */
  products: Record<string, SnapshotProduct>
  /** Product `metadata.legacy_id` (Convex id) to Medusa product id, published products only. */
  legacy_ids: Record<string, string>
  /** Distinct paid orders per product (inside the order window). */
  popularity: Record<string, number>
  paid_order_count: number
  /** Per product, partner products that cleared the privacy thresholds, best first. */
  co: Record<string, CoEntry[]>
}

export type RawOrderItem = {
  product_id?: string | null
  variant_id?: string | null
  quantity?: number | null
  /** Medusa returns the quantity here when it is missing from `quantity` (see sources.ts). */
  detail?: { quantity?: number | null } | null
  title?: string | null
  unit_price?: number | null
  metadata?: Record<string, unknown> | null
}

export type RawOrder = {
  id: string
  display_id?: number | string | null
  custom_display_id?: number | string | null
  status?: string | null
  created_at?: string | Date | null
  customer_id?: string | null
  metadata?: Record<string, unknown> | null
  /** Original total from the shared paid-check loader, never the graph post-return total. */
  total?: unknown
  payment_collections?: { status?: string | null; payments?: GuardedPayment[] | null }[] | null
  items?: RawOrderItem[] | null
}

export type CardVariant = {
  id: string
  title: string
  denomination: number | null
  unit: string | null
  price: number | null
  currency_code: string
  in_stock: boolean
}

export type RecommendationCard = {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  brand: string | null
  strain_type: StrainType | null
  tier: string | null
  category: { id: string; handle: string; name: string } | null
  from_price: number | null
  currency_code: string
  in_stock: boolean
  /** Size labelling help for the storefront (`sizeLabel({ title, denomination, unit })`). */
  unit: string | null
  /** Plain-language reason; never an effect claim. */
  reason?: string
  basis?: string
}
