import { buildSnapshot, CatalogRow } from "../snapshot"
import type { RawOrder, Snapshot } from "../types"

export const NOW = Date.parse("2026-10-11T00:00:00Z")
export const DAY = 86_400_000

export function row(
  id: string,
  options: {
    title?: string
    category?: [string, string, string]
    brand?: string
    tier?: string
    strain?: string
    price?: number
    legacyId?: string
    stock?: boolean
    sizes?: { id: string; denomination: number; price?: number; stock?: boolean }[]
    featured?: boolean
  } = {}
): CatalogRow {
  const [catId, catHandle, catName] = options.category ?? ["cat_flower", "flower", "Flower"]
  const sizes = options.sizes ?? [
    { id: `${id}_v1`, denomination: 0.125, price: options.price ?? 40, stock: options.stock ?? true },
  ]
  return {
    id,
    handle: id.replace(/_/g, "-").toLowerCase(),
    title: options.title ?? id,
    thumbnail: `https://img.example/${id}.webp`,
    metadata: { unit: "oz", ...(options.legacyId ? { legacy_id: options.legacyId } : {}) },
    categories: [{ id: catId, handle: catHandle, name: catName }],
    sales_channels: [{ id: "sc_1" }],
    strain_profile: {
      strain_type: options.strain ?? "hybrid",
      tier: options.tier ?? "aaa",
      brands: options.brand ? [options.brand] : [],
      featured: options.featured ?? false,
    },
    variants: sizes.map((s) => ({
      id: s.id,
      title: `${s.denomination}oz`,
      metadata: { denomination: s.denomination },
      manage_inventory: true,
      allow_backorder: false,
      calculated_price: { calculated_amount: s.price ?? options.price ?? 40 },
    })),
  }
}

/** Stock for a variant id: every variant has 10 units unless listed in `outOfStock`. */
export function availabilityFor(rows: CatalogRow[], outOfStock: string[] = []): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of rows) for (const v of r.variants ?? []) out[v.id] = outOfStock.includes(v.id) ? 0 : 10
  return out
}

export function order(
  id: string,
  options: {
    customer?: string | null
    status?: string
    paid?: boolean
    legacyPaid?: boolean
    daysAgo?: number
    lines: (
      | string
      | { product?: string | null; variant?: string | null; quantity?: number; legacyProduct?: string; legacyDenomination?: number; title?: string }
    )[]
  }
): RawOrder {
  return {
    id,
    display_id: 1,
    status: options.status ?? "completed",
    created_at: new Date(NOW - (options.daysAgo ?? 10) * DAY).toISOString(),
    customer_id: options.customer === undefined ? `cus_${id}` : options.customer,
    custom_display_id: options.legacyPaid ? id : null,
    metadata: options.legacyPaid ? { legacy_order_id: `legacy_${id}`, legacy_order_number: id, legacy_payment: { status: "completed" } } : {},
    payment_collections: [{ status: options.paid === false ? "not_paid" : "completed", payments: [{
      provider_id: "pp_cashapp_default", amount: 40,
      captured_at: options.paid === false ? null : "2026-01-01",
    }] }] as never,

    items: options.lines.map((line) => {
      if (typeof line === "string") {
        return { product_id: line, variant_id: `${line}_v1`, quantity: 1, title: line, metadata: {} }
      }
      return {
        product_id: line.product === undefined ? null : line.product,
        variant_id: line.variant === undefined ? null : line.variant,
        quantity: line.quantity ?? 1,
        title: line.title ?? "Line",
        metadata: line.legacyProduct
          ? { legacy_product_id: line.legacyProduct, legacy_denomination: line.legacyDenomination }
          : {},
      }
    }),
  }
}

export function snapshotOf(
  rows: CatalogRow[],
  orders: RawOrder[] = [],
  outOfStock: string[] = []
): Snapshot {
  return buildSnapshot({
    now: NOW,
    products: rows,
    orders,
    availability: availabilityFor(rows, outOfStock),
    brandNames: { zatomic: "Zatomic", "710-labs": "710 Labs" },
    currency_code: "usd",
    region_id: "reg_1",
    sales_channel_id: "sc_1",
  })
}
