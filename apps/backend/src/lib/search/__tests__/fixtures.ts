import { buildSnapshot } from "../catalog"
import type { Row } from "../db"
import type { SearchRow } from "../query"
import type { Snapshot } from "../types"

type Light = {
  id: string
  title: string
  brand?: string
  brandSlug?: string
  category: string
  categoryName: string
  subcategory?: string
  tier?: string
  strain?: string
  sizes?: string[]
  price?: number
  in_stock?: boolean
  thc?: number | null
  product_type?: string
  feelings?: string[]
}

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()

export const PRODUCTS: Light[] = [
  { id: "p1", title: "Wedding Cake", brand: "Pacific Stone", brandSlug: "pacific-stone", category: "flower", categoryName: "Flower", strain: "indica", tier: "aaa", sizes: ["3.5g", "7g", "14g", "28g"], price: 45 },
  { id: "p2", title: "Wedding Cake", brand: "STIIIZY", brandSlug: "stiiizy", category: "vapes", categoryName: "Vapes", subcategory: "pod", strain: "hybrid", price: 35 },
  { id: "p3", title: "Wedding Cake Gummies", brand: "Devour", brandSlug: "devour", category: "edibles", categoryName: "Edibles", subcategory: "gummy", price: 25, in_stock: false },
  { id: "p4", title: "Blue Dream", brand: "Jeeter", brandSlug: "jeeter", category: "pre-rolls", categoryName: "Pre-Rolls", strain: "sativa", price: 45, product_type: "Baby Jeeter" },
  { id: "p5", title: "Gelato", brand: "Jeeter", brandSlug: "jeeter", category: "pre-rolls", categoryName: "Pre-Rolls", strain: "hybrid", price: 45 },
  { id: "p6", title: "Sunset Sherbet", brand: "Dank", brandSlug: "dank", category: "vapes", categoryName: "Vapes", subcategory: "cartridge", strain: "indica", price: 20 },
  { id: "p7", title: "Jeeter Juice", brand: "Raw Garden", brandSlug: "raw-garden", category: "vapes", categoryName: "Vapes", subcategory: "disposable", strain: "sativa", price: 38 },
  { id: "p8", title: "OG Kush", category: "flower", categoryName: "Flower", strain: "indica", tier: "aa", sizes: ["3.5g", "28g"], price: 30 },
  { id: "p9", title: "Chocolate Bites", brand: "Kiva", brandSlug: "kiva", category: "edibles", categoryName: "Edibles", subcategory: "chocolate", price: 34 },
  { id: "p10", title: "Live Rosin Badder", brand: "710 Labs", brandSlug: "710-labs", category: "extracts", categoryName: "Extracts", subcategory: "live-rosin", tier: "solventless", price: 70 },
]

export function lightRows(products: Light[] = PRODUCTS): Row[] {
  return products.map((p) => ({
    product_id: p.id,
    handle: fold(p.title).replace(/ /g, "-") + "-" + p.id,
    title: p.title,
    title_norm: fold(p.title),
    thumbnail: null,
    brand: p.brand ?? null,
    brand_slugs: p.brandSlug ? [p.brandSlug] : [],
    brand_names: p.brand ? [p.brand] : [],
    brand_text: fold(p.brand ?? ""),
    category_handles: [p.category],
    category_names: [p.categoryName],
    subcategory: p.subcategory ?? null,
    tier: p.tier ?? null,
    strain_type: p.strain ?? null,
    product_type: p.product_type ?? null,
    product_type_slug: p.product_type ? fold(p.product_type).replace(/ /g, "-") : null,
    size_keys: p.sizes ?? [],
    sales_channel_ids: ["sc_1"],
    price_from: p.price ?? null,
    in_stock: p.in_stock !== false,
    thc: p.thc ?? null,
    ...(p.feelings ? { feelings: p.feelings } : {}),
  }))
}

export function fixtureSnapshot(products: Light[] = PRODUCTS): Snapshot {
  return buildSnapshot(lightRows(products))
}

/** A search row as the SQL would return it, with per-token match flags. */
export function searchRow(
  p: { title: string; brand?: string; meta?: string; in_stock?: boolean; price?: number; id?: string },
  match: boolean[],
  extra: Partial<SearchRow> = {}
): SearchRow {
  const row: SearchRow = {
    product_id: p.id ?? fold(p.title),
    handle: fold(p.title).replace(/ /g, "-"),
    title: p.title,
    title_norm: fold(p.title),
    thumbnail: null,
    brand: p.brand ?? null,
    brand_text: fold(p.brand ?? ""),
    meta_text: fold(p.meta ?? ""),
    strain_type: null,
    price_from: p.price ?? 30,
    price_to: p.price ?? 30,
    in_stock: p.in_stock !== false,
    featured: false,
    rating: null,
    popularity: 0,
    thc: null,
    product_created_at: null,
    total_n: 1,
    thc_n: 0,
    rank: 0,
    ...extra,
  }
  match.forEach((m, i) => {
    row[`m${i}`] = m
    row[`w${i}`] = m ? 0.8 : 0
    row[`t${i}`] = 0
    row[`b${i}`] = 0
  })
  return row
}
