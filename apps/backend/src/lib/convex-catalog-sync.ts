import { weightSize } from "./inventory/weight"
import { createHash } from "crypto"
import { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils"
import {
  createInventoryItemsWorkflow,
  createInventoryLevelsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  updateInventoryLevelsWorkflow,
  updateProductsWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"
import { SalePriceSyncResult, syncSalePrices } from "./sale-prices"
import { requireWarehouse } from "./store-bootstrap"
import { storeHasOrders } from "./store-has-orders"
import { STRAIN_MODULE } from "../modules/strain"
import StrainModuleService from "../modules/strain/service"
import { LAB_FIELDS } from "./lab-data/types"
import { publishedAtPatch } from "./catalog/published-at"

// Convex -> Medusa catalog upsert, keyed by product metadata.legacy_id. Used by
// src/scripts/import-convex.ts (full sync, drafts missing products).
//
// Medusa owns stock: every mirrored variant has manage_inventory=true and is
// linked to inventory items stocked at the "Rapidfire Warehouse" location.
//  - inventoryMode "shared": one inventory item per product (sku
//    `<handle>-pool`) holding masterStockQuantity, counted in units of the
//    smallest size for packs, half-grams for weights. Weight links are grams x 2, so Medusa derives each size's availability
//    as floor(pool / required_quantity).
//  - inventoryMode "by_denomination": one inventory item per size (sku
//    `<handle>-<size>`) holding stockByDenomination[size], required_quantity 1.
// Items are matched by sku and reused; variants Convex no longer lists are
// deleted.

export type ConvexDoc = Record<string, any> & { _id: string }

export type SyncResult = {
  categories_created: number
  created: number
  updated: number
  unchanged: number
  drafted: number
  variants_deleted: number
  // Products with at least one base price that would change (counted in a dry run too).
  prices_changed: number
  // Ids of the variants the sync deletes (or would delete in a dry run).
  variant_ids_to_delete: string[]
  inventory_items_created: number
  levels_set: number
  // The "Rapid Fire sale" price list after the sync (null when it could not run).
  sale_prices: SalePriceSyncResult | null
  failed: string[]
}

// "missing" (the default everywhere) only stocks levels that do not exist yet,
// so a re-import never undoes sales that Medusa has since recorded. "set"
// overwrites warehouse stock with the Convex numbers and must be asked for
// explicitly (IMPORT_STOCK=set in import-convex.ts).
/**
 * The variant's regular (base) USD prices: not in any price list and without
 * rules. `variants.prices` also returns price-list prices (the "Rapid Fire
 * sale" list), which are not the import's to compare or rewrite.
 */
export function baseUsdPrices(prices: any[] | null | undefined): any[] {
  return (prices ?? []).filter(
    (x) =>
      x.currency_code === CURRENCY && !x.price_list_id && !x.rules_count
  )
}

/** True when the variant's base USD price differs from what the import wants. */
export function basePriceChanged(
  current: any[] | null | undefined,
  wanted: { amount: number }[]
): boolean {
  const base = baseUsdPrices(current)
  return (
    base.length !== wanted.length ||
    (wanted.length === 1 && Number(base[0].amount) !== wanted[0].amount)
  )
}

export type StockMode = "set" | "missing"

// IMPORT_STOCK: unset or "missing" keeps Medusa's stock; "set" overwrites it.
export function resolveStockMode(value: string | undefined): StockMode {
  const mode = (value ?? "").trim().toLowerCase()
  if (mode === "" || mode === "missing") {
    return "missing"
  }
  if (mode === "set") {
    return "set"
  }
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `IMPORT_STOCK must be "missing" (default) or "set", got "${value}"`
  )
}

// Product description and subtitle protection ---------------------------------
//
// The store writes its own product descriptions (src/scripts/apply-product-
// descriptions.ts sets metadata.description_source "generated-*"; staff edit
// them in the admin), while most Convex products have no description at all.
// A re-import therefore must never blank a Medusa value or replace one it does
// not own:
//  - an empty Convex value never changes anything;
//  - an empty Medusa value is filled from Convex;
//  - a non-empty Medusa value that differs is replaced only when the sync wrote
//    it earlier AND the live field still matches its own last-imported hash,
//    or when the run was started with IMPORT_DESCRIPTIONS=convex. The old shared
//    description_source marker alone cannot prove ownership after a staff edit.
export type DescriptionImportMode = "protect" | "convex"

export const DESCRIPTION_SOURCE_CONVEX = "convex"

// IMPORT_DESCRIPTIONS: unset or empty keeps Medusa's descriptions ("protect");
// "convex" lets a non-empty Convex description or subtitle replace a different
// non-empty Medusa one, including generated and human-edited ones.
export function resolveDescriptionMode(
  value: string | undefined
): DescriptionImportMode {
  const mode = (value ?? "").trim().toLowerCase()
  if (mode === "" || mode === "protect") {
    return "protect"
  }
  if (mode === "convex") {
    return "convex"
  }
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `IMPORT_DESCRIPTIONS must be unset or "convex", got "${value}"`
  )
}

function isBlank(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === ""
}

function copyHash(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export type DescriptionPlan = {
  // Only the fields to write; absent means "leave as is".
  update: { subtitle?: string; description?: string }
  // Metadata keys to merge, including ownership-only updates for matching copy.
  metadata: Record<string, string>
}

export function planDescriptionUpdate(
  current: {
    subtitle?: string | null
    description?: string | null
    metadata?: Record<string, unknown> | null
  },
  incoming: { subtitle?: string | null; description?: string | null },
  mode: DescriptionImportMode
): DescriptionPlan {
  const update: DescriptionPlan["update"] = {}
  const metadata: Record<string, string> = {}

  for (const field of ["subtitle", "description"] as const) {
    const next = incoming[field]
    const now = current[field]
    if (isBlank(next)) {
      continue
    }
    const hashKey = `${field}_convex_hash`
    const ownedBySync = typeof now === "string" && current.metadata?.[hashKey] === copyHash(now)
    const mayReplace = mode === "convex" || ownedBySync
    if (isBlank(now) || (mayReplace && now !== next)) {
      update[field] = next as string
      metadata[hashKey] = copyHash(next as string)
    } else if (mode === "convex" && !ownedBySync) {
      metadata[hashKey] = copyHash(next as string)
    }
  }

  if (update.description !== undefined) {
    metadata.description_source = DESCRIPTION_SOURCE_CONVEX
  }
  return { update, metadata }
}

// Upserts the Rapidfire catalog (categories + products) from Convex into
// Medusa, keyed by product metadata.legacy_id. Existing products are updated
// (title, subtitle, description, images, status, category, prices, sizes,
// strain profile, inventory kits and warehouse stock), variants Convex no
// longer lists are deleted, and products missing from the export are set to
// draft. See src/lib/convex-catalog-sync.ts for the inventory model.
//
// Usage:
//   CONVEX_EXPORT_PATH=/path/to/export.zip npx medusa exec ./src/scripts/import-convex.ts
//
// Stock: by default (IMPORT_STOCK=missing) only warehouse levels that do not
// exist yet are stocked, so a re-run never undoes sales Medusa has recorded.
// Overwriting stock with the Convex numbers needs an explicit IMPORT_STOCK=set
// (a deliberate initial/reset import only). Any other value is rejected.
//
// Needs a bootstrapped store (the "Rapidfire Warehouse" location, US region):
// `medusa db:migrate` does it on a fresh database, see the initial-data-seed
// migration script.
//
// CONVEX_EXPORT_PATH (or the older CONVEX_EXPORT_DIR) may point at a
// `npx convex export` zip, its unzipped directory, or a directory of JSON dumps
// (categories.json / products.json, either a bare array or a Convex HTTP API
// `{ value: [...] }` response).

const CURRENCY = "usd"
const COUNTRY = "us"

const COUNT_UNITS = new Set([
  "unit", "units", "count", "counts", "each", "item", "items",
  "piece", "pieces", "pc", "pcs",
])

function toAmount(cents: number | undefined): number | undefined {
  return typeof cents === "number" && cents > 0 ? cents / 100 : undefined
}

function sizeLabel(denomination: number, unit: string | undefined): string {
  const u = (unit ?? "").trim()
  if (!u || COUNT_UNITS.has(u.toLowerCase())) {
    return denomination === 1 ? "1 unit" : `${denomination} units`
  }
  return `${denomination}${u}`
}

function variantPrice(p: ConvexDoc, d: number | undefined): number | undefined {
  if (d !== undefined) {
    const byDenomination = p.priceByDenomination?.[String(d)]
    if (typeof byDenomination === "number" && byDenomination > 0) {
      return toAmount(byDenomination)
    }
  }
  return toAmount(p.priceCents)
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size))
  }
  return out
}

type StoreContext = { salesChannelId: string; shippingProfileId: string }

// Makes sure the USD currency is supported and the US region exists, and
// returns the default sales channel and shipping profile new products attach
// to. It never creates a region or touches payment providers: the bootstrap
// migration (src/lib/store-bootstrap.ts) creates the region, and
// src/scripts/setup-store.ts decides its payment providers (the always-
// authorizing pp_system_default must never be added to a production region).
export async function ensureStoreContext(
  container: MedusaContainer,
  readOnly = false
): Promise<StoreContext> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: [store] } = await query.graph({
    entity: "store",
    fields: ["id", "default_sales_channel_id", "supported_currencies.*"],
  })
  if (!store) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "No store found: on a fresh database run `npx medusa db:migrate` (the initial-data-seed migration script bootstraps the store)"
    )
  }
  const currencies = (store.supported_currencies ?? []).map((c: any) => ({
    currency_code: c.currency_code,
    is_default: c.currency_code === CURRENCY,
  }))
  if (!readOnly && !currencies.some((c: any) => c.currency_code === CURRENCY)) {
    currencies.push({ currency_code: CURRENCY, is_default: true })
    await updateStoresWorkflow(container).run({
      input: {
        selector: { id: store.id },
        update: { supported_currencies: currencies },
      },
    })
  }

  const { data: regions } = await query.graph({
    entity: "region",
    fields: ["id"],
    filters: { currency_code: CURRENCY },
  })
  if (!regions.length) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `No ${CURRENCY} region for ${COUNTRY} found: on a fresh database run \`npx medusa db:migrate\` (the initial-data-seed migration script creates it), then src/scripts/setup-store.ts`
    )
  }

  const { data: [shippingProfile] } = await query.graph({
    entity: "shipping_profile",
    fields: ["id"],
  })
  if (!shippingProfile) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "No shipping profile found; run medusa db:migrate first"
    )
  }
  return {
    salesChannelId: store.default_sales_channel_id as string,
    shippingProfileId: shippingProfile.id,
  }
}

function strainFields(p: ConvexDoc) {
  return {
    strain_type: p.strainType ?? null,
    lineage: p.lineage ?? null,
    tier: p.tier ?? null,
    base: p.base ?? null,
    subcategory: p.subcategory ?? null,
    thc_percentage: p.thcPercentage ?? null,
    cbd_percentage: p.cbdPercentage ?? null,
    potency_level: p.potencyLevel ?? null,
    potency_profile: p.potencyProfile ?? null,
    consumption: p.consumption ?? null,
    effects: p.effects ?? [],
    terpenes: p.terpenes ?? [],
    flavor_notes: p.flavorNotes ?? [],
    brands: p.brand ?? [],
    brand_collaborators: p.brandCollaborators ?? [],
    rating: p.rating ?? null,
    nose_rating: p.noseRating ?? null,
    limited: p.limited ?? false,
    featured: p.featured ?? false,
    on_sale: p.onSale ?? false,
    eligible_for_rewards: p.eligibleForRewards ?? false,
    eligible_for_deals: p.eligibleForDeals ?? false,
    is_vip_exclusive: p.isVipExclusive ?? false,
    batch_id: p.batchId ?? null,
  }
}

// Metadata keys that staff edit in the admin after the first import (Low stock
// page, product widgets, Buying settings). The import writes them only when it
// CREATES a product or size; a re-import never touches them on an existing one.
// Add a key here whenever an admin screen starts writing a key the import also writes.
/** On a product this sync created and has not published yet. */
export const PUBLISH_PENDING = "import_publish_pending"

export const STAFF_OWNED_PRODUCT_METADATA_KEYS = [
  "low_stock_threshold",
  "reorder_pack_size",
] as const
export const STAFF_OWNED_VARIANT_METADATA_KEYS = [
  "popular",
  "low_stock_threshold",
] as const

/**
 * The day the old shop added a product, as its publish date. Without it the publish subscriber dates every imported
 * product today, so the whole catalog shows as "New" for a month and "Newest" cannot tell them apart. Nothing for a
 * draft (it is new when staff publish it) or a row without a date.
 */
function oldShopListingDate(p: ConvexDoc, status: ProductStatus): Record<string, string> | null {
  const added = new Date(p._creationTime)
  return Number.isFinite(added.getTime()) ? publishedAtPatch({ status }, added) : null
}

function withoutKeys<T extends Record<string, unknown>>(
  meta: T,
  keys: readonly string[]
): Partial<T> {
  const out: Record<string, unknown> = { ...meta }
  for (const k of keys) delete out[k]
  return out as Partial<T>
}

// ---- Re-import guard (audit 3, finding 5) -------------------------------------
// A catalog re-import is a first-load tool. Once the store has orders, staff
// have been editing the catalog, so it refuses unless the owner says so.
export function resolveAllowReset(value: string | undefined): boolean {
  const v = (value ?? "").trim().toLowerCase()
  if (v === "" || v === "false") return false
  if (v === "true") return true
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    'IMPORT_ALLOW_RESET must be "true" or unset'
  )
}

// IMPORT_DRY_RUN parses like IMPORT_ALLOW_RESET but also accepts 1/0, and a typo
// throws: a misspelt value must never turn a preview into a real write.
export function resolveDryRun(value: string | undefined, name = "IMPORT_DRY_RUN"): boolean {
  const v = (value ?? "").trim().toLowerCase()
  if (v === "" || v === "false" || v === "0") return false
  if (v === "true" || v === "1") return true
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `${name} must be "true", "false", "1", "0" or unset`
  )
}

export async function describeImportGuard(
  container: MedusaContainer,
  allowReset: boolean
): Promise<{ has_orders: boolean; would_refuse: boolean }> {
  const has_orders = await storeHasOrders(container)
  return { has_orders, would_refuse: has_orders && !allowReset }
}

export async function assertImportAllowed(
  container: MedusaContainer,
  allowReset: boolean
): Promise<void> {
  if (allowReset) return
  if (await storeHasOrders(container)) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Refusing to re-import the catalog: this store already has orders, so staff edits " +
        "(prices, stock thresholds, sale prices, photos) would be put at risk. " +
        "Set IMPORT_ALLOW_RESET=true only if the owner has approved it."
    )
  }
}

function productMetadata(p: ConvexDoc) {
  const shared =
    p.inventoryMode === "shared" || p.inventoryMode === "shared_weight"
  return {
    legacy_id: p._id,
    inventory_mode: shared ? "shared" : "by_denomination",
    unit: p.unit ?? null,
    master_stock_unit: p.masterStockUnit ?? null,
    net_weight: p.netWeight ?? null,
    net_weight_unit: p.netWeightUnit ?? null,
    pack_size: p.packSize ?? null,
    product_type: p.productType ?? null,
    eligible_for_upgrade: p.eligibleForUpgrade ?? false,
    upgrade_price: toAmount(p.upgradePrice) ?? null,
    deal_type: p.dealType ?? null,
    low_stock_threshold: p.lowStockThreshold ?? null,
    early_access_until: p.earlyAccessUntil ?? null,
    tags: p.tags ?? [],
  }
}

function variantMetadata(p: ConvexDoc, d: number | undefined) {
  return {
    denomination: d ?? null,
    sale_price: d !== undefined
      ? toAmount(p.salePriceByDenomination?.[String(d)]) ?? null
      : null,
    popular: d !== undefined && (p.popularDenomination ?? []).includes(d),
  }
}

type InventoryItemRef = {
  id: string
  stock_unit?: string | null
  levels: Map<string, { id: string; stocked: number }>
}

type InventoryContext = {
  locationId: string
  mode: StockMode
  items: Map<string, InventoryItemRef>
  levelCreates: {
    inventory_item_id: string
    location_id: string
    stocked_quantity: number
  }[]
  levelUpdates: {
    inventory_item_id: string
    location_id: string
    stocked_quantity: number
  }[]
}

type StockPlan = {
  // Inventory items the product needs, keyed by sku.
  items: Map<string, { title: string; stock: number; stock_unit?: "half_gram" }>
  // Which item (and how many of it) each size consumes, keyed by size
  // (undefined key is stored as "default").
  links: Map<string, { sku: string; required: number }>
}

function sizeKey(d: number | undefined): string {
  return d === undefined ? "default" : String(d)
}

function quantity(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function stockPlan(
  p: ConvexDoc,
  handle: string,
  denominations: (number | undefined)[],
  labels: string[]
): StockPlan {
  const items: StockPlan["items"] = new Map()
  const links: StockPlan["links"] = new Map()
  const shared =
    p.inventoryMode === "shared" || p.inventoryMode === "shared_weight"
  const weights = labels.map(weightSize)

  if (shared) {
    const sku = `${handle}-pool`
    const isWeight = weights.some((w) => w !== null)
    if (isWeight && weights.some((w) => w === null)) throw new Error("Shared stock mixes weight and pack sizes.")
    const sizes = denominations.filter((d): d is number => d !== undefined)
    const smallest = sizes.length ? Math.min(...sizes) : 1
    const conversion = isWeight ? Math.min(...weights as number[]) : 1
    const stock = quantity(p.masterStockQuantity) * conversion
    if (isWeight && !Number.isSafeInteger(stock)) throw new Error("Shared stock must be a whole number of half-grams.")
    items.set(sku, {
      title: `${p.name} (shared stock)`,
      stock,
      ...(isWeight ? { stock_unit: "half_gram" as const } : {}),
    })
    for (const [i, d] of denominations.entries()) {
      let required: number
      if (isWeight) required = weights[i]!
      else if (d === undefined) required = 1
      else {
        // Exact whole-number ratio only, as listing drafts require: a rounded
        // ratio would let the pool oversell the odd size.
        const ratio = d / smallest
        if (!(smallest > 0) || Math.abs(ratio - Math.round(ratio)) > 1e-9 || Math.round(ratio) < 1) {
          throw new Error(`Shared pack size ${d} is not a whole-number multiple of the smallest size ${smallest}.`)
        }
        required = Math.round(ratio)
      }
      links.set(sizeKey(d), { sku, required })
    }
    return { items, links }
  }

  denominations.forEach((d, i) => {
    const sku = d === undefined ? handle : `${handle}-${d}`
    const fromSize =
      d === undefined ? undefined : p.stockByDenomination?.[String(d)]
    items.set(sku, {
      title: `${p.name} (${labels[i]})`,
      stock: quantity(fromSize ?? p.stock),
    })
    links.set(sizeKey(d), { sku, required: 1 })
  })
  return { items, links }
}

async function loadInventoryContext(
  container: MedusaContainer,
  mode: StockMode
): Promise<InventoryContext> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const warehouse = await requireWarehouse(container)
  const { data: rows } = await query.graph({
    entity: "inventory_item",
    fields: [
      "id",
      "sku",
      "metadata",
      "location_levels.id",
      "location_levels.location_id",
      "location_levels.stocked_quantity",
    ],
    pagination: { skip: 0, take: 1000000 },
  })
  const items = new Map<string, InventoryItemRef>()
  for (const row of rows as any[]) {
    if (!row.sku) {
      continue
    }
    const levels = new Map<string, { id: string; stocked: number }>()
    for (const l of row.location_levels ?? []) {
      levels.set(l.location_id, {
        id: l.id,
        stocked: Number(l.stocked_quantity),
      })
    }
    items.set(row.sku, { id: row.id, stock_unit: row.metadata?.stock_unit, levels })
  }
  return {
    locationId: warehouse.id,
    mode,
    items,
    levelCreates: [],
    levelUpdates: [],
  }
}

// A reused SKU must keep its stock unit, including when moving FROM weight
// to count inventory. Preserved levels cannot be reinterpreted by new links.
function assertStockUnits(ctx: InventoryContext, plan: StockPlan) {
  for (const [sku, item] of plan.items) {
    const existing = ctx.items.get(sku)
    if (existing && (existing.stock_unit ?? null) !== (item.stock_unit ?? null)) {
      throw new Error(`Cannot change stock unit for ${sku}. Convert legacy weight pools with convert-flower-pools-to-half-grams before re-importing; weight inventory cannot be reused for pack counts.`)
    }
  }
}

// Brings one product's inventory items, variant links and warehouse levels in
// line with the Convex document. Levels are only queued here (see
// flushInventory). Returns true when something changed. A dry run computes and
// counts the same item creations and level changes but writes nothing (a
// product that does not exist yet has an empty productId and no variants).
async function reconcileInventory(
  container: MedusaContainer,
  ctx: InventoryContext,
  productId: string,
  plan: StockPlan,
  result: SyncResult,
  dry = false
): Promise<boolean> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  let changed = false

  assertStockUnits(ctx, plan)
  // Items: reuse by sku, create the rest (with their warehouse level).
  const missing = [...plan.items].filter(([sku]) => !ctx.items.has(sku))
  if (missing.length && dry) {
    // Registered as placeholders so a shared item is counted once.
    missing.forEach(([sku, it]) => {
      ctx.items.set(sku, {
        id: `dry:${sku}`,
        stock_unit: it.stock_unit,
        levels: new Map([[ctx.locationId, { id: "", stocked: it.stock }]]),
      })
    })
    result.inventory_items_created += missing.length
    changed = true
  } else if (missing.length) {
    const { result: created } = await createInventoryItemsWorkflow(
      container
    ).run({
      input: {
        items: missing.map(([sku, it]) => ({
          sku,
          title: it.title,
          requires_shipping: true,
          metadata: { stock_unit: it.stock_unit ?? null },
          location_levels: [
            { location_id: ctx.locationId, stocked_quantity: it.stock },
          ],
        })),
      },
    })
    created.forEach((item: any, i: number) => {
      ctx.items.set(missing[i][0], {
        id: item.id,
        stock_unit: missing[i][1].stock_unit,
        levels: new Map([[ctx.locationId, { id: "", stocked: missing[i][1].stock }]]),
      })
    })
    result.inventory_items_created += created.length
    changed = true
  }

  for (const [sku, it] of plan.items) {
    const item = ctx.items.get(sku)!
    const level = item.levels.get(ctx.locationId)
    if (!level) {
      ctx.levelCreates.push({
        inventory_item_id: item.id,
        location_id: ctx.locationId,
        stocked_quantity: it.stock,
      })
      changed = true
    } else if (ctx.mode === "set" && level.stocked !== it.stock) {
      ctx.levelUpdates.push({
        inventory_item_id: item.id,
        location_id: ctx.locationId,
        stocked_quantity: it.stock,
      })
      changed = true
    }
  }

  // Variant links.
  const { data: variants } = productId
    ? await query.graph({
        entity: "product_variant",
        fields: [
          "id",
          "manage_inventory",
          "metadata",
          "inventory_items.inventory_item_id",
          "inventory_items.required_quantity",
        ],
        filters: { product_id: productId },
      })
    : { data: [] as any[] }
  const dismiss: Record<string, any>[] = []
  const create: Record<string, any>[] = []
  const manage: string[] = []
  for (const v of variants as any[]) {
    const d = v.metadata?.denomination
    const target = plan.links.get(sizeKey(typeof d === "number" ? d : undefined))
    if (!target) {
      continue
    }
    const itemId = ctx.items.get(target.sku)!.id
    const current: any[] = v.inventory_items ?? []
    const linked =
      current.length === 1 &&
      current[0].inventory_item_id === itemId &&
      Number(current[0].required_quantity) === target.required
    if (!linked) {
      for (const c of current) {
        if (c.inventory_item_id !== itemId) {
          dismiss.push({
            [Modules.PRODUCT]: { variant_id: v.id },
            [Modules.INVENTORY]: { inventory_item_id: c.inventory_item_id },
          })
        }
      }
      create.push({
        [Modules.PRODUCT]: { variant_id: v.id },
        [Modules.INVENTORY]: { inventory_item_id: itemId },
        data: { required_quantity: target.required },
      })
      changed = true
    }
    if (v.manage_inventory !== true) {
      manage.push(v.id)
      changed = true
    }
  }
  if (!dry && dismiss.length) {
    await link.dismiss(dismiss)
  }
  if (!dry && create.length) {
    await link.create(create)
  }
  // At once, not with the levels at the end: a new size of a product that is on sale counts its stock from here on, and
  // has none until its level is written. Set on the product module, because the product workflows would add a default
  // inventory item to variants that are linked on purpose.
  if (!dry && manage.length) {
    await container.resolve(Modules.PRODUCT).updateProductVariants({ id: manage }, { manage_inventory: true })
  }
  return changed
}

// Writes the queued level changes.
async function flushInventory(
  container: MedusaContainer,
  ctx: InventoryContext,
  result: SyncResult,
  dry = false
) {
  if (dry) {
    result.levels_set += ctx.levelCreates.length + ctx.levelUpdates.length
    return
  }
  for (const group of chunk(ctx.levelCreates, 200)) {
    await createInventoryLevelsWorkflow(container).run({
      input: { inventory_levels: group },
    })
  }
  for (const group of chunk(ctx.levelUpdates, 200)) {
    await updateInventoryLevelsWorkflow(container).run({
      input: { updates: group },
    })
  }
  result.levels_set += ctx.levelCreates.length + ctx.levelUpdates.length
}

type SyncInput = {
  categories?: ConvexDoc[]
  products: ConvexDoc[]
  // Draft Medusa products whose legacy_id is not in `products`. Only safe when
  // `products` is the complete catalog.
  draftMissing?: boolean
  stockMode?: StockMode
  // Skips the "store already has orders" refusal (IMPORT_ALLOW_RESET=true).
  allowReset?: boolean
  // Plans the whole sync and counts what it would change, but writes nothing.
  dryRun?: boolean
  // Defaults to IMPORT_DESCRIPTIONS (see resolveDescriptionMode).
  descriptionMode?: DescriptionImportMode
  log?: (message: string) => void
}

export async function syncConvexCatalog(
  container: MedusaContainer,
  input: SyncInput
): Promise<SyncResult> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const productService = container.resolve(Modules.PRODUCT)
  const strainService: StrainModuleService = container.resolve(STRAIN_MODULE)
  const log = input.log ?? (() => {})
  const categories = input.categories ?? []
  const descriptionMode =
    input.descriptionMode ?? resolveDescriptionMode(process.env.IMPORT_DESCRIPTIONS)

  const result: SyncResult = {
    categories_created: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    drafted: 0,
    variants_deleted: 0,
    prices_changed: 0,
    variant_ids_to_delete: [],
    inventory_items_created: 0,
    levels_set: 0,
    sale_prices: null,
    failed: [],
  }

  const dry = input.dryRun === true
  // A dry run only reports; the guard's verdict is described by describeImportGuard.
  if (!dry) await assertImportAllowed(container, input.allowReset === true)

  const { salesChannelId, shippingProfileId } = await ensureStoreContext(
    container,
    dry
  )
  const inventory = await loadInventoryContext(
    container,
    input.stockMode ?? "missing"
  )

  // Categories (create missing only) ----------------------------------------
  const { data: existingCategories } = await query.graph({
    entity: "product_category",
    fields: ["id", "handle", "metadata"],
    pagination: { skip: 0, take: 100000 },
  })
  const categoryIdByHandle = new Map<string, string>(
    existingCategories.map((c: any) => [c.handle, c.id])
  )
  const categoryHandleByLegacyId = new Map<string, string>()
  for (const c of existingCategories as any[]) {
    const legacy = c.metadata?.legacy_id
    if (typeof legacy === "string") {
      categoryHandleByLegacyId.set(legacy, c.handle)
    }
  }
  for (const c of categories) {
    if (c.slug) {
      categoryHandleByLegacyId.set(c._id, c.slug)
    }
  }
  const newCategories = categories
    .filter((c) => c.slug && !categoryIdByHandle.has(c.slug))
    .map((c) => ({
      name: c.name,
      handle: c.slug,
      description: c.description || undefined,
      is_active: c.visible !== false,
      rank: typeof c.order === "number" ? c.order : undefined,
      metadata: {
        legacy_id: c._id,
        hero_image: typeof c.heroImage === "string" ? c.heroImage : null,
        highlight: c.highlight ?? null,
        benefits: c.benefits ?? [],
        denominations: c.denominations ?? [],
        units: c.units ?? [],
        tiers: c.tiers ?? [],
        bases: c.bases ?? [],
        brands: c.brands ?? [],
        strain_types: c.strainTypes ?? [],
        subcategories: c.subcategories ?? [],
      },
    }))
  if (newCategories.length && dry) {
    result.categories_created = newCategories.length
  } else if (newCategories.length) {
    const { result: made } = await createProductCategoriesWorkflow(
      container
    ).run({ input: { product_categories: newCategories } })
    made.forEach((c: any) => categoryIdByHandle.set(c.handle, c.id))
    result.categories_created = newCategories.length
  }
  log(`Categories ready (${result.categories_created} created)`)

  // Existing products, one query ------------------------------------------------
  const { data: existing } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "handle",
      "title",
      "subtitle",
      "description",
      "status",
      "thumbnail",
      "metadata",
      "images.url",
      "categories.id",
      "options.id",
      "options.title",

      "variants.id",
      "variants.sku",
      "variants.options.value",
      "variants.options.option.title",
      "variants.manage_inventory",
      "variants.metadata",
      "variants.prices.amount",
      "variants.prices.currency_code",
      // Needed to tell base prices from sale-list prices (see baseUsdPrices).
      "variants.prices.price_list_id",
      "variants.prices.rules_count",
      "strain_profile.*",
    ],
    pagination: { skip: 0, take: 100000 },
  })
  // Option values are read through the module: the query graph returns an empty
  // `options.values` for these products.
  const optionValuesById = new Map<string, { id: string; value: string }[]>()
  const allOptions = await productService.listProductOptions(
    {},
    { relations: ["values"], take: null }
  )
  for (const option of allOptions) {
    optionValuesById.set(
      option.id,
      (option.values ?? []).map((v) => ({ id: v.id, value: v.value }))
    )
  }
  const byLegacyId = new Map<string, any>()
  for (const e of existing as any[]) {
    const legacy = e.metadata?.legacy_id
    if (typeof legacy === "string") {
      byLegacyId.set(legacy, e)
    }
  }
  const handles = new Set((existing as any[]).map((e) => e.handle))

  const seen = new Set<string>()
  const toPublish: string[] = []
  let processed = 0

  for (const p of input.products) {
    const handle = toMedusaHandle(p.slug as string | undefined)
    if (!p._id || !handle || !p.name) {
      result.failed.push(`${p._id ?? "?"}: missing _id, slug or name`)
      continue
    }
    seen.add(p._id)

    // A product that is on sale and got a new size, which has no stock count until its inventory is written.
    let uncounted: string | undefined
    try {
      const denominations: (number | undefined)[] =
        Array.isArray(p.availableDenominations) && p.availableDenominations.length
          ? [...p.availableDenominations].sort((a, b) => a - b)
          : [undefined]
      const labels = denominations.map((d) =>
        d === undefined ? "Default" : sizeLabel(d, p.unit)
      )

      const categoryHandle =
        p.categorySlug ?? categoryHandleByLegacyId.get(p.categoryId)
      const categoryId = categoryHandle
        ? categoryIdByHandle.get(categoryHandle)
        : undefined
      const imageUrls = [
        ...new Set(
          [p.image, ...(p.gallery ?? [])].filter(
            (u): u is string => typeof u === "string" && /^https?:\/\//.test(u)
          )
        ),
      ]
      const status = p.available && !p.archived
        ? ProductStatus.PUBLISHED
        : ProductStatus.DRAFT
      const subtitle: string | null = p.shortDescription || null
      const description: string | null = p.description || null
      const thumbnail = imageUrls[0] ?? null
      const strain = strainFields(p)
      const inventoryPlan = stockPlan(p, handle, denominations, labels)
      const metadata = productMetadata(p)
      const weightPool = [...inventoryPlan.items.values()].find((item) => item.stock_unit === "half_gram")
      if (weightPool && typeof metadata.low_stock_threshold === "number") {
        const factor = Math.min(...[...inventoryPlan.links.values()].map((link) => link.required))
        metadata.low_stock_threshold = Math.floor(metadata.low_stock_threshold) * factor / 2
      }
      // Refuse either direction before updating any product or variant data.
      assertStockUnits(inventory, inventoryPlan)

      const current = byLegacyId.get(p._id)
      let productId: string
      let productChanged = false

      if (!current) {
        if (handles.has(handle)) {
          throw new MedusaError(
          MedusaError.Types.DUPLICATE_ERROR,
          "handle already used by a product without legacy_id"
        )
        }
        if (dry) {
          await reconcileInventory(container, inventory, "", inventoryPlan, result, true)
          result.created++
          handles.add(handle)
          processed++
          continue
        }
        const variants = denominations.map((d, i) => {
          const amount = variantPrice(p, d)
          return {
            title: labels[i],
            sku: d === undefined ? handle : `${handle}-${d}`,
            // Switched on by reconcileInventory once the variant is linked to
            // its inventory item (otherwise Medusa adds a default one).
            manage_inventory: false,
            allow_backorder: false,
            options: { Size: labels[i] },
            prices: amount === undefined
              ? []
              : [{ amount, currency_code: CURRENCY }],
            metadata: variantMetadata(p, d),
          }
        })
        const { result: [product] } = await createProductsWorkflow(
          container
        ).run({
          input: {
            products: [{
              title: p.name,
              handle,
              subtitle: subtitle ?? undefined,
              description: description ?? undefined,
              // Published at the very end, once its stock is counted: a sync that stops halfway leaves a draft, not a
              // product that sells without a stock count. The mark lets the next run finish it.
              status: ProductStatus.DRAFT,
              thumbnail: thumbnail ?? undefined,
              images: imageUrls.map((url) => ({ url })),
              category_ids: categoryId ? [categoryId] : [],
              shipping_profile_id: shippingProfileId,
              sales_channels: [{ id: salesChannelId }],
              options: [{ title: "Size", values: labels }],
              variants,
              metadata: {
                ...metadata,
                ...planDescriptionUpdate({}, { subtitle, description }, descriptionMode).metadata,
                ...oldShopListingDate(p, status),
                ...(status === ProductStatus.PUBLISHED ? { [PUBLISH_PENDING]: true } : {}),
              },
            }],
          },
        })
        const profile = await strainService.createStrainProfiles({
          legacy_id: p._id,
          ...strain,
        })
        await link.create({
          [Modules.PRODUCT]: { product_id: product.id },
          [STRAIN_MODULE]: { strain_profile_id: profile.id },
        })
        handles.add(handle)
        productId = product.id
        result.created++
      } else {
        productId = current.id
        // Update path: build only the parts that differ.
        const update: Record<string, any> = { id: current.id }
        if (current.title !== p.name) update.title = p.name
        // Subtitle and description: never blank or replace a value the sync
        // does not own (see planDescriptionUpdate).
        const descriptionPlan = planDescriptionUpdate(
          current,
          { subtitle, description },
          descriptionMode
        )
        Object.assign(update, descriptionPlan.update)
        // Status: only the downgrade is written (Convex says unavailable or
        // archived -> draft), and only for a published product: proposed,
        // rejected and draft are staff workflow states. Never published here.
        if (status === ProductStatus.DRAFT && current.status === ProductStatus.PUBLISHED) {
          update.status = ProductStatus.DRAFT
        }
        // Photos and category are filled only while empty, never overwritten
        // (studio photos and re-categorising belong to staff). The staff-owned
        // metadata keys are never written either.
        if (!current.thumbnail && thumbnail) update.thumbnail = thumbnail
        if (!(current.images ?? []).length && imageUrls.length) {
          update.images = imageUrls.map((url) => ({ url }))
        }
        if (!(current.categories ?? []).length && categoryId) {
          update.category_ids = [categoryId]
        }
        const mergedMetadata = {
          ...(current.metadata ?? {}),
          ...withoutKeys(metadata, STAFF_OWNED_PRODUCT_METADATA_KEYS),
          ...descriptionPlan.metadata,
        }
        // Staff published it in the meantime: from now on its status is theirs.
        if (mergedMetadata[PUBLISH_PENDING] === true && current.status !== ProductStatus.DRAFT) mergedMetadata[PUBLISH_PENDING] = ""
        if (!same(mergedMetadata, current.metadata)) {
          update.metadata = mergedMetadata
        }

        // Variants: match by denomination, fall back to sku.
        const currentVariants: any[] = current.variants ?? []
        const matchedIds = new Set<string>()
        const variantUpdates: Record<string, any>[] = []
        const sizeOption = (current.options ?? []).find(
          (o: any) => o.title === "Size"
        )
        const optionValues = optionValuesById.get(sizeOption?.id) ?? []
        const knownValues = new Set<string>(optionValues.map((v) => v.value))
        let needsNewOptionValue = false
        let pricesChangedHere = false
        let optionUpdate: { id: string; values: string[] } | undefined

        denominations.forEach((d, i) => {
          const sku = d === undefined ? handle : `${handle}-${d}`
          const match = currentVariants.find(
            (v) =>
              !matchedIds.has(v.id) &&
              (v.metadata?.denomination ?? null) === (d ?? null)
          ) ?? currentVariants.find((v) => !matchedIds.has(v.id) && v.sku === sku)
          const amount = variantPrice(p, d)
          const prices = amount === undefined
            ? []
            : [{ amount, currency_code: CURRENCY }]
          const vMeta = variantMetadata(p, d)

          if (!match) {
            if (!knownValues.has(labels[i])) needsNewOptionValue = true
            variantUpdates.push({
              title: labels[i],
              sku,
              // Switched on by reconcileInventory after linking.
              manage_inventory: false,
              allow_backorder: false,
              options: { Size: labels[i] },
              prices,
              metadata: vMeta,
            })
            return
          }
          matchedIds.add(match.id)
          const vu: Record<string, any> = { id: match.id }
          if (basePriceChanged(match.prices, prices)) {
            vu.prices = prices
            pricesChangedHere = true
          }
          const mergedVMeta = {
            ...(match.metadata ?? {}),
            ...withoutKeys(vMeta, STAFF_OWNED_VARIANT_METADATA_KEYS),
          }
          if (!same(mergedVMeta, match.metadata)) vu.metadata = mergedVMeta
          if (Object.keys(vu).length > 1) variantUpdates.push(vu)
        })
        // Variants Convex no longer lists are left out of the update below,
        // which makes the workflow delete them.
        const strayCount = currentVariants.filter(
          (v) => !matchedIds.has(v.id)
        ).length
        if (pricesChangedHere) result.prices_changed++
        result.variant_ids_to_delete.push(
          ...currentVariants.filter((v) => !matchedIds.has(v.id)).map((v) => v.id as string)
        )
        if (variantUpdates.length || strayCount) {
          // The workflow treats `variants` as the full set and deletes any
          // variant left out, so pass every kept, untouched variant by id too.
          const touched = new Set(variantUpdates.map((v) => v.id))
          const sizeOf = (id: string) => {
            const v = currentVariants.find((x) => x.id === id)
            const o = (v?.options ?? []).find(
              (x: any) => x.option?.title === "Size"
            )
            if (o) return { Size: o.value }
            // Repairs a variant that lost its option link.
            const d = v?.metadata?.denomination
            return { Size: typeof d === "number" ? sizeLabel(d, p.unit) : "Default" }
          }
          update.variants = [
            ...variantUpdates.map((v) =>
              v.id ? { ...v, options: sizeOf(v.id) } : v
            ),
            ...currentVariants
              .filter((v) => matchedIds.has(v.id) && !touched.has(v.id))
              .map((v) => ({ id: v.id, options: sizeOf(v.id) })),
          ]
          result.variants_deleted += strayCount
          productChanged = true
        }
        // Size values the product keeps: those of kept variants plus new ones.
        const keptValues = new Set<string>(
          currentVariants
            .filter((v) => matchedIds.has(v.id))
            .flatMap((v) =>
              (v.options ?? [])
                .filter((x: any) => x.option?.title === "Size")
                .map((x: any) => x.value as string)
            )
        )
        denominations.forEach((_, i) => {
          if (!knownValues.has(labels[i])) keptValues.add(labels[i])
        })
        const staleValueIds = optionValues
          .filter((v) => !keptValues.has(v.value))
          .map((v) => v.id)
        if (needsNewOptionValue && sizeOption) {
          const values = [...new Set([...knownValues, ...labels])]
          optionUpdate = { id: sizeOption.id, values }
        }

        // Strain profile.
        const profile = current.strain_profile
        // Existing lab values belong to the lab-data workflows. Omit them
        // rather than copying a snapshot over a later staff save.
        const strainUpdate = Object.fromEntries(
          Object.entries(strain).filter(([key]) => !LAB_FIELDS.some((field) => field === key))
        )
        let strainChanged = false
        if (profile) {
          strainChanged = Object.entries(strainUpdate).some(
            ([key, value]) => !same(value, profile[key])
          )
        }

        // New size values must exist on the option before variants use them.
        if (optionUpdate && !dry) {
          await productService.updateProductOptions(optionUpdate.id, {
            values: optionUpdate.values,
          })
        }
        if (Object.keys(update).length > 1 && !dry) {
          await updateProductsWorkflow(container).run({
            input: { products: [update] } as any,
          })
          // Only now does the new size exist. A product that the old shop withdrew is a draft already.
          if (current.status === ProductStatus.PUBLISHED && update.status !== ProductStatus.DRAFT && variantUpdates.some((v) => !v.id)) {
            uncounted = current.id
          }
        }
        // Drop size values that no variant uses any more.
        if (staleValueIds.length && dry) {
          productChanged = true
        } else if (staleValueIds.length) {
          await productService.softDeleteProductOptionValues(staleValueIds)
          productChanged = true
        }
        if (dry) {
          if (!profile) strainChanged = true
        } else if (!profile) {
          const created = await strainService.createStrainProfiles({
            legacy_id: p._id,
            ...strain,
          })
          await link.create({
            [Modules.PRODUCT]: { product_id: current.id },
            [STRAIN_MODULE]: { strain_profile_id: created.id },
          })
          strainChanged = true
        } else if (strainChanged) {
          await strainService.updateStrainProfiles({ id: profile.id, ...strainUpdate })
        }

        if (optionUpdate || Object.keys(update).length > 1 || strainChanged) {
          productChanged = true
        }
      }

      // Inventory: items, variant links and warehouse levels.
      const inventoryChanged = await reconcileInventory(
        container,
        inventory,
        productId,
        inventoryPlan,
        result,
        dry
      )
      if (status === ProductStatus.PUBLISHED && (!current || (current.status === ProductStatus.DRAFT && current.metadata?.[PUBLISH_PENDING] === true))) {
        toPublish.push(productId)
        if (current) productChanged = true
      }
      if (current) {
        if (productChanged || inventoryChanged) {
          result.updated++
        } else {
          result.unchanged++
        }
      }
    } catch (e) {
      result.failed.push(`${handle}: ${(e as Error).message}`)
      if (uncounted) {
        try {
          await updateProductsWorkflow(container).run({
            input: { products: [{ id: uncounted, status: ProductStatus.DRAFT, metadata: { [PUBLISH_PENDING]: true } }] } as any,
          })
          result.failed.push(`${handle}: taken off sale, because its new size has no stock count yet; the next import puts it back`)
        } catch (e) {
          result.failed.push(`${handle}: ON SALE WITHOUT A STOCK COUNT, take it off sale by hand: ${(e as Error).message}`)
        }
      }
    }
    processed++
    if (processed % 50 === 0) {
      log(`Processed ${processed} products...`)
    }
  }

  await flushInventory(container, inventory, result, dry)

  // Medusa drops a metadata key that is written as "".
  for (const group of chunk(dry ? [] : toPublish, 50)) {
    try {
      await updateProductsWorkflow(container).run({
        input: { products: group.map((id) => ({ id, status: ProductStatus.PUBLISHED, metadata: { [PUBLISH_PENDING]: "" } })) } as any,
      })
    } catch (e) {
      result.failed.push(`publish batch: ${(e as Error).message}`)
    }
  }

  // Sale prices: variant.metadata.sale_price is only data; Medusa charges the
  // "Rapid Fire sale" price list, which is rebuilt from the metadata just written.
  try {
    // A dry run previews the sale list from the variant metadata as it is now
    // (the metadata the import would write is not stored in a dry run).
    result.sale_prices = await syncSalePrices(container, { log, dryRun: dry })
  } catch (e) {
    result.failed.push(`sale prices: ${(e as Error).message}`)
  }

  // Products missing from the full input become draft ------------------------
  if (input.draftMissing) {
    const missing = (existing as any[]).filter(
      (e) =>
        typeof e.metadata?.legacy_id === "string" &&
        !seen.has(e.metadata.legacy_id) &&
        e.status === ProductStatus.PUBLISHED
    )
    for (const group of chunk(missing, 50)) {
      if (dry) {
        result.drafted += group.length
        continue
      }
      try {
        await updateProductsWorkflow(container).run({
          input: {
            products: group.map((e) => ({
              id: e.id,
              status: ProductStatus.DRAFT,
            })),
          } as any,
        })
        result.drafted += group.length
      } catch (e) {
        result.failed.push(`draft batch: ${(e as Error).message}`)
      }
    }
  }

  return result
}

/**
 * Medusa handles must be URL-safe kebab case. Convex archived products carry
 * slugs like `aa-papaya--archived-1784900542708`; collapse repeated dashes and
 * strip anything else Medusa rejects. Live slugs are already valid and pass
 * through unchanged, so storefront URLs stay the same.
 */
export function toMedusaHandle(slug: string | undefined | null): string | undefined {
  if (!slug) {
    return undefined
  }
  const handle = slug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
  return handle || undefined
}
