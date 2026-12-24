import { DEFAULT_SETTINGS, type ForecastSettings } from "../config"
import type { RawOrder } from "../../recommendations/types"
import type { BuildForecastInput, CartRow, CatalogProduct, InventoryRow } from "../types"

// Noon in Los Angeles on Sunday 2026-10-11: "today" is 2026-10-11, the last
// complete day 2026-10-10.
export const NOW = Date.parse("2026-10-11T19:00:00Z")
export const DAY = 86_400_000
export const WAREHOUSE = "sloc_wh"

/** An instant N days before NOW (same time of day). */
export const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString()

export type Size = { id: string; denomination: number; price: number; rq?: number; item?: string }

export function product(
  id: string,
  options: {
    title?: string
    brand?: string | null
    category?: [string, string]
    legacyId?: string | null
    createdDaysAgo?: number
    status?: string
    sizes?: Size[]
    metadata?: Record<string, unknown>
  } = {}
): CatalogProduct {
  const [catId, catName] = options.category ?? ["cat_flower", "Flower"]
  const sizes = options.sizes ?? [{ id: `${id}_v1`, denomination: 1, price: 20 }]
  const legacy = options.legacyId === undefined ? `legacy_${id}` : options.legacyId
  return {
    id,
    title: options.title ?? `Product ${id}`,
    handle: id.toLowerCase(),
    status: options.status ?? "published",
    created_at: daysAgo(options.createdDaysAgo ?? 1),
    metadata: { ...(legacy ? { legacy_id: legacy } : {}), ...(options.metadata ?? {}) },
    categories: [{ id: catId, name: catName, handle: catName.toLowerCase() }],
    strain_profile: { brands: options.brand === null ? [] : [options.brand ?? "acme"] },
    variants: sizes.map((s) => ({
      id: s.id,
      title: `${s.denomination}`,
      manage_inventory: true,
      metadata: { denomination: s.denomination },
      calculated_price: { calculated_amount: s.price },
      inventory_items: [{ inventory_item_id: s.item ?? `${id}_item`, required_quantity: s.rq ?? 1 }],
    })),
  }
}

/** A shared pool: one item, sizes using 1, 2 and 4 pool units. */
export function poolProduct(id: string, options: Parameters<typeof product>[1] = {}): CatalogProduct {
  return product(id, {
    ...options,
    sizes: [
      { id: `${id}_s1`, denomination: 0.125, price: 40, rq: 1, item: `${id}_pool` },
      { id: `${id}_s2`, denomination: 0.25, price: 70, rq: 2, item: `${id}_pool` },
      { id: `${id}_s4`, denomination: 0.5, price: 120, rq: 4, item: `${id}_pool` },
    ],
  })
}

export function inventory(id: string, stocked: number, reserved = 0, incoming = 0, sku?: string): InventoryRow {
  return {
    id,
    sku: sku ?? id,
    title: id,
    location_levels: [
      { location_id: WAREHOUSE, stocked_quantity: stocked, reserved_quantity: reserved, incoming_quantity: incoming },
      // Another location's stock is never counted.
      { location_id: "sloc_other", stocked_quantity: 1000, reserved_quantity: 0, incoming_quantity: 0 },
    ],
  }
}

let orderSeq = 0

export function order(
  lines: { variant: string; product: string; qty: number }[],
  options: { daysAgo: number; paid?: "native" | "legacy" | false; status?: string; customer?: string }
): RawOrder {
  orderSeq++
  const paid = options.paid ?? "native"
  return {
    id: `order_${orderSeq}`,
    status: options.status ?? "completed",
    created_at: daysAgo(options.daysAgo),
    customer_id: options.customer ?? `cus_${orderSeq}`,
    custom_display_id: paid === "legacy" ? String(orderSeq) : null,
    metadata: paid === "legacy" ? { legacy_order_id: `legacy_${orderSeq}`, legacy_order_number: String(orderSeq), legacy_payment: { status: "completed" } } : paid === false ? { legacy_payment: { status: "pending" } } : {},
    payment_collections: paid === "native" ? [{ status: "completed" }] : [],
    items: lines.map((l) => ({
      product_id: l.product,
      variant_id: l.variant,
      quantity: null,
      detail: { quantity: l.qty },
      title: l.product,
      unit_price: 10,
      metadata: {},
    })),
  }
}

export function cart(id: string, lines: { variant: string; qty: number }[], hoursAgo: number, completed = false): CartRow {
  return {
    id,
    updated_at: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
    completed_at: completed ? new Date(NOW).toISOString() : null,
    items: lines.map((l) => ({ variant_id: l.variant, quantity: l.qty })),
  }
}

export function settings(patch: Partial<ForecastSettings> = {}): ForecastSettings {
  return { ...DEFAULT_SETTINGS, brands: {}, ...patch }
}

export function input(patch: Partial<BuildForecastInput>): BuildForecastInput {
  return {
    now: NOW,
    settings: settings(),
    products: [],
    inventory: [],
    locationId: WAREHOUSE,
    orders: [],
    carts: [],
    stockHistory: [],
    searchDemand: [],
    brandNames: { acme: "Acme Farms" },
    ...patch,
  }
}

/** Store history starts this many days ago (an order of any status marks the start). */
export function historyStarter(days = 120): RawOrder {
  return order([], { daysAgo: days, paid: false, status: "canceled" })
}
