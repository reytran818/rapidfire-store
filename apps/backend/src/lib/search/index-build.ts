// Builds the search document table: one row per published product, with the
// text fields folded for matching and the live facts (price, stock) resolved.
// Pure builders (buildDoc) are unit tested; the SQL parts are thin.

import { catalogFeelings } from "./feelings"
import { createHash } from "crypto"
import { isPlaceholderZero } from "../lab-data/completeness"
import { screenFreeText } from "../lab-data/public-view"
import { normaliseStrainType } from "../lab-data/vocab"
import { type Db, pgTextArray, queryRows } from "./db"
import { foldField, slugify, slugToLabel } from "./normalize"
import { BUDGET_TABLE, CHANNEL_STOCK_SCHEMA_STATEMENTS, FEELINGS_SCHEMA_STATEMENTS, SCHEMA_STATEMENTS, SEARCH_TABLE, VARIANT_SCHEMA_STATEMENTS } from "./schema-sql"
import { sizeKeyFromVariantTitle, sizeSearchWords } from "./sizes"

/** Brand slugs that need more than Title Case. */
const BRAND_LABELS: Record<string, string> = {
  cbx: "CBX",
  "710-labs": "710 Labs",
  stiiizy: "STIIIZY",
}

/** Tier slugs that are letter grades. */
const TIER_LABELS: Record<string, string> = {
  a: "A",
  aa: "AA",
  aaa: "AAA",
  aaaa: "AAAA",
}

export function brandLabel(slug: string): string {
  return slugToLabel(slug, BRAND_LABELS)
}

export function tierLabel(slug: string): string {
  return TIER_LABELS[slug] ?? slugToLabel(slug)
}

export type SearchVariant = {
  id: string
  size_key: string | null
  price: number | null
  in_stock_channel_ids: string[]
}

type RawVariant = {
  id: string
  title: string
  price_set_id: string | null
  price?: number | null
  in_stock_channel_ids: string[]
}

export type RawProduct = {
  id: string
  handle: string
  title: string
  subtitle: string | null
  description: string | null
  thumbnail: string | null
  created_at: string | Date | null
  /** metadata.published_at, stamped by the server on the first publish. */
  published_at?: string | null
  product_type: string | null
  sales_channel_ids: string[] | null
  category_handles: string[] | null
  category_names: string[] | null
  strain_type: string | null
  lineage: string | null
  tier: string | null
  subcategory: string | null
  brands: string[] | null
  effects_source?: "staff" | "ai_suggested" | null
  effects: string[] | null
  terpenes: string[] | null
  flavor_notes: string[] | null
  thc_percentage: number | null
  /** True only when a certificate stands behind the lab numbers (strain_profile.lab_certified). */
  lab_certified?: boolean | null
  thc_mg_per_unit: number | null
  thc_mg_total: number | null
  coa_url: string | null
  lab_tested_at: string | Date | null
  data_source: string | null
  potency_unit: string | null
  featured: boolean | null
  on_sale: boolean | null
  rating: number | null
  popularity: number | string | null
  price_from: string | number | null
  price_to: string | number | null
  in_stock: boolean | null
  in_stock_sales_channel_ids?: string[] | null
  size_titles: string[] | null
  variants?: RawVariant[]
}

export type SearchDoc = {
  feelings: string[]
  effects_source: "staff" | "ai_suggested"
  product_id: string
  handle: string
  title: string
  title_norm: string
  thumbnail: string | null
  brand: string | null
  brand_slugs: string[]
  brand_names: string[]
  brand_text: string
  category_handles: string[]
  category_names: string[]
  subcategory: string | null
  tier: string | null
  strain_type: string | null
  product_type: string | null
  product_type_slug: string | null
  size_keys: string[]
  variants: SearchVariant[]
  sales_channel_ids: string[]
  price_from: number | null
  price_to: number | null
  in_stock: boolean
  in_stock_sales_channel_ids: string[]
  thc: number | null
  featured: boolean
  on_sale: boolean
  rating: number | null
  /** Units ordered in the last 90 days (paid orders only, current order version). */
  popularity: number
  product_created_at: string | null
  meta_text: string
  name_text: string
  /** Weighted full-text inputs: A title+brand, B category/type, C lineage/sizes, D prose. */
  a_text: string
  b_text: string
  c_text: string
  d_text: string
}

function num(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") {
    return null
  }
  const n = typeof value === "number" ? value : Number.parseFloat(value)
  return Number.isFinite(n) ? n : null
}

/** THC percent only when a person entered it; the importer's 0 is not data. */
export function realThc(raw: Pick<
  RawProduct,
  | "lab_certified"
  | "thc_percentage"
  | "thc_mg_per_unit"
  | "thc_mg_total"
  | "coa_url"
  | "lab_tested_at"
  | "data_source"
  | "potency_unit"
>): number | null {
  // Search ranks by THC only for a certified product (the same rule as the store's lab view).
  if (raw.lab_certified !== true) {
    return null
  }
  if (raw.potency_unit === "mg") {
    return null
  }
  const thc = num(raw.thc_percentage)
  if (thc === null) {
    return null
  }
  const lab = {
    thc_percentage: thc,
    thc_mg_per_unit: num(raw.thc_mg_per_unit),
    thc_mg_total: num(raw.thc_mg_total),
    coa_url: raw.coa_url,
    lab_tested_at: raw.lab_tested_at ? new Date(raw.lab_tested_at).toISOString() : null,
    data_source: (raw.data_source as "manual" | "bulk_upload" | "coa_ai" | null) ?? null,
  }
  if (isPlaceholderZero(lab)) {
    return null
  }
  return thc
}

function clean(values: Array<string | null | undefined>): string[] {
  return values.map((v) => (v ?? "").trim()).filter(Boolean)
}

function glueMg(text: string): string {
  return text.replace(/(\d)\s+mg\b/gi, "$1mg")
}

/**
 * The date the "newest" sort orders by: the server-stamped publish date, so a draft made long ago or a product
 * re-imported today is not ranked by its row creation date. The creation date is only the fallback for a product
 * published before the stamp existed (the stamp's backfill writes the creation date, so the two agree).
 */
export function newestSortDate(raw: { created_at: string | Date | null; published_at?: string | null }): string | null {
  const stamped = typeof raw.published_at === "string" ? Date.parse(raw.published_at) : Number.NaN
  if (Number.isFinite(stamped)) return new Date(stamped).toISOString()
  return raw.created_at ? new Date(raw.created_at).toISOString() : null
}

export function buildDoc(raw: RawProduct): SearchDoc {
  const strain = raw.strain_type ? normaliseStrainType(raw.strain_type) : null
  const brandSlugs = clean(raw.brands ?? []).map((b) => b.toLowerCase())
  const brandNames = brandSlugs.map(brandLabel)
  const tier = raw.tier?.trim().toLowerCase() || null
  const subcategory = raw.subcategory?.trim().toLowerCase() || null
  const productType = raw.product_type?.trim() || null
  const categoryHandles = clean(raw.category_handles ?? [])
  const categoryNames = clean(raw.category_names ?? [])

  const sizeKeys = Array.from(
    new Set((raw.size_titles ?? []).map((t) => sizeKeyFromVariantTitle(t)).filter((k): k is string => !!k))
  ).sort((a, b) => Number.parseFloat(a) - Number.parseFloat(b))
  const sizeWords = sizeSearchWords(sizeKeys)
  const sizeText = foldField([...(raw.size_titles ?? []), ...sizeWords].join(" "))

  const titleNorm = foldField(raw.title)
  const brandText = foldField([...brandNames, ...brandSlugs.map((s) => s.replace(/-/g, " "))].join(" "))
  const strainWords = [strain, raw.strain_type].filter(Boolean).join(" ")
  const tierWords = tier ? `${tierLabel(tier)} ${tier.replace(/-/g, " ")}` : ""
  const metaParts = [
    ...categoryNames,
    ...categoryHandles.map((h) => h.replace(/-/g, " ")),
    subcategory ? subcategory.replace(/-/g, " ") : "",
    tierWords,
    strainWords,
    productType ?? "",
    raw.lineage ?? "",
    sizeText,
  ]
  const metaText = foldField(metaParts.join(" "))
  const nameText = foldField([titleNorm, brandText, metaText].join(" "))

  // Lab text reaches search only as the store shows it: terpenes only behind a certificate, and flavour notes
  // only after the same compliance screen the store view applies (lib/lab-data/public-view.ts).
  const terpenes = raw.lab_certified === true ? raw.terpenes ?? [] : []
  const flavourNotes = (raw.flavor_notes ?? []).map(screenFreeText).filter((note): note is string => note !== null)
  const prose = glueMg(
    [raw.subtitle ?? "", (raw.description ?? "").slice(0, 1200), ...(raw.effects ?? []), ...terpenes, ...flavourNotes].join(" ")
  )

  return {
    feelings: catalogFeelings(raw.effects),
    effects_source: raw.effects_source === "ai_suggested" ? "ai_suggested" : "staff",
    product_id: raw.id,
    handle: raw.handle,
    title: raw.title,
    title_norm: titleNorm,
    thumbnail: raw.thumbnail,
    brand: brandNames[0] ?? null,
    brand_slugs: brandSlugs,
    brand_names: brandNames,
    brand_text: brandText,
    category_handles: categoryHandles,
    category_names: categoryNames,
    subcategory,
    tier,
    strain_type: strain,
    product_type: productType,
    product_type_slug: productType ? slugify(productType) || null : null,
    size_keys: sizeKeys,
    variants: (raw.variants ?? []).map((variant) => ({
      id: variant.id,
      size_key: sizeKeyFromVariantTitle(variant.title),
      price: num(variant.price),
      in_stock_channel_ids: variant.in_stock_channel_ids,
    })),
    sales_channel_ids: clean(raw.sales_channel_ids ?? []),
    price_from: num(raw.price_from),
    price_to: num(raw.price_to),
    in_stock: raw.in_stock === true,
    in_stock_sales_channel_ids: clean(raw.in_stock_sales_channel_ids ?? []),
    thc: realThc(raw),
    featured: raw.featured === true,
    on_sale: raw.on_sale === true,
    rating: num(raw.rating) && (num(raw.rating) as number) > 0 ? num(raw.rating) : null,
    popularity: Math.max(0, Math.round(Number(raw.popularity ?? 0)) || 0),
    product_created_at: newestSortDate(raw),
    meta_text: metaText,
    name_text: nameText,
    a_text: `${raw.title} ${brandNames.join(" ")}`,
    b_text: [...categoryNames, subcategory ?? "", tierWords, strainWords, productType ?? ""].join(" "),
    c_text: [raw.lineage ?? "", sizeText].join(" "),
    d_text: prose,
  }
}

export function docHash(doc: SearchDoc): string {
  return createHash("md5").update(JSON.stringify(doc)).digest("hex")
}

// ---- SQL -------------------------------------------------------------------

const RAW_PRODUCTS_SQL = `
with channel_stock as (
  -- Medusa reserves each component at one location; split stock cannot supply a line.
  select il.inventory_item_id, scl.sales_channel_id,
         max(il.stocked_quantity - il.reserved_quantity) as qty
  from inventory_level il
  join stock_location sl on sl.id = il.location_id and sl.deleted_at is null
  join sales_channel_stock_location scl on scl.stock_location_id = sl.id and scl.deleted_at is null
  where il.deleted_at is null
  group by il.inventory_item_id, scl.sales_channel_id
),
avail as (
  select pvii.variant_id, psc.sales_channel_id,
         bool_and(ii.id is not null and pvii.required_quantity > 0
           and coalesce(lv.qty, 0) >= pvii.required_quantity) as ok
  from product_variant_inventory_item pvii
  join product_variant v on v.id = pvii.variant_id and v.deleted_at is null
  join product_sales_channel psc on psc.product_id = v.product_id and psc.deleted_at is null
  join sales_channel sc on sc.id = psc.sales_channel_id and sc.deleted_at is null
  left join inventory_item ii on ii.id = pvii.inventory_item_id and ii.deleted_at is null
  left join channel_stock lv on lv.inventory_item_id = pvii.inventory_item_id and lv.sales_channel_id = psc.sales_channel_id
  where pvii.deleted_at is null
  group by pvii.variant_id, psc.sales_channel_id
),
variant_facts as (
  select v.id, v.product_id, v.title, ps.price_set_id,
         array(
           select psc.sales_channel_id
           from product_sales_channel psc
           join sales_channel sc on sc.id = psc.sales_channel_id and sc.deleted_at is null
           left join avail a on a.variant_id = v.id and a.sales_channel_id = psc.sales_channel_id
           where psc.product_id = v.product_id and psc.deleted_at is null
             and (v.manage_inventory is false or v.allow_backorder or coalesce(a.ok, false))
           order by psc.sales_channel_id
         ) as in_stock_channel_ids
  from product_variant v
  left join product_variant_price_set ps on ps.variant_id = v.id and ps.deleted_at is null
  where v.deleted_at is null
),
var as (
  select product_id,
         bool_or(cardinality(in_stock_channel_ids) > 0) as in_stock,
         array_agg(distinct title) as size_titles,
         jsonb_agg(jsonb_build_object('id', id, 'title', title, 'price_set_id', price_set_id,
           'in_stock_channel_ids', in_stock_channel_ids) order by id) as variants
  from variant_facts
  group by product_id
),
pop as (
  -- Units in the last 90 days from paid orders, counting each order once: only the
  -- order's current version (order_item keeps one row per edit version).
  select li.product_id, sum(oi.quantity)::int as units
  from order_item oi
  join order_line_item li on li.id = oi.item_id
  join "order" o on o.id = oi.order_id and oi.version = o.version
  where oi.deleted_at is null and o.deleted_at is null and o.status not in ('canceled', 'draft')
    and o.created_at > now() - interval '90 days' and li.product_id is not null
    -- Same tester sources as loadTesterFilter: staff customer/order flags and
    -- the importer's server-owned loyalty flag. Buyer-writable metadata is ignored.
    and not exists (
      select 1 from staff_flag sf where sf.deleted_at is null and sf.flag = 'tester'
        and ((sf.target_type = 'customer' and sf.target_id = o.customer_id)
          or (sf.target_type = 'order' and sf.target_id = o.id))
    )
    and not exists (
      select 1 from loyalty_account la where la.deleted_at is null and la.customer_id = o.customer_id
        and la.metadata -> 'legacy_internal' ->> 'is_tester' = 'true'
    )
    and (
      exists (
        select 1 from order_payment_collection opc
        join payment_collection pc on pc.id = opc.payment_collection_id and pc.deleted_at is null
        where opc.order_id = o.id and opc.deleted_at is null and pc.status = 'completed'
      )
      -- SQL twin of isLegacyOrder: cart metadata alone cannot prove import identity.
      or (
        o.metadata->'legacy_payment'->>'status' = 'completed'
        and btrim(o.custom_display_id) <> ''
        and btrim(o.custom_display_id) = btrim(o.metadata->>'legacy_order_number')
        and jsonb_typeof(o.metadata->'legacy_order_id') = 'string'
        and btrim(o.metadata->>'legacy_order_id') <> ''
      )
    )
  group by li.product_id
),
sc as (
  select product_id, array_agg(sales_channel_id order by sales_channel_id) as ids
  from product_sales_channel where deleted_at is null group by product_id
),
cat as (
  select pcp.product_id,
         array_agg(c.handle order by c.rank, c.handle) as handles,
         array_agg(c.name order by c.rank, c.handle) as names
  from product_category_product pcp
  join product_category c on c.id = pcp.product_category_id
       and c.deleted_at is null and c.is_active and not c.is_internal
  group by pcp.product_id
)
select p.id, p.handle, p.title, p.subtitle, p.description, p.thumbnail, p.created_at,
       p.metadata->>'published_at' as published_at,
       p.metadata->>'product_type' as product_type,
       sc.ids as sales_channel_ids, cat.handles as category_handles, cat.names as category_names,
       s.strain_type, s.lineage, s.tier, s.subcategory, s.brands, s.effects, s.effects_source, s.terpenes, s.flavor_notes,
       s.thc_percentage, s.thc_mg_per_unit, s.thc_mg_total, s.coa_url, s.lab_tested_at, s.lab_certified,
       s.data_source, s.potency_unit, s.featured, s.on_sale, s.rating, coalesce(pop.units, 0) as popularity,
       var.in_stock, var.size_titles, coalesce(var.variants, '[]'::jsonb) as variants
from product p
left join var on var.product_id = p.id
left join sc on sc.product_id = p.id
left join cat on cat.product_id = p.id
left join pop on pop.product_id = p.id
left join product_product_strain_strain_profile l on l.product_id = p.id and l.deleted_at is null
left join strain_profile s on s.id = l.strain_profile_id and s.deleted_at is null
where p.status = 'published' and p.deleted_at is null
order by p.id`

const UPSERT_SQL = `
insert into "${SEARCH_TABLE}" (
  feelings, effects_source, product_id, handle, title, title_norm, thumbnail, brand, brand_slugs, brand_names, brand_text,
  category_handles, category_names, subcategory, tier, strain_type, product_type, product_type_slug,
  size_keys, variants, sales_channel_ids, price_from, price_to, in_stock, in_stock_sales_channel_ids, thc, featured, on_sale, rating, popularity,
  product_created_at, meta_text, name_text, tsv, doc_hash, refreshed_at
)
select r.feelings, r.effects_source, r.product_id, r.handle, r.title, r.title_norm, r.thumbnail, r.brand, r.brand_slugs, r.brand_names, r.brand_text,
  r.category_handles, r.category_names, r.subcategory, r.tier, r.strain_type, r.product_type, r.product_type_slug,
  r.size_keys, r.variants, r.sales_channel_ids, r.price_from, r.price_to, r.in_stock, r.in_stock_sales_channel_ids, r.thc, r.featured, r.on_sale, r.rating, r.popularity,
  r.product_created_at, r.meta_text, r.name_text,
  setweight(to_tsvector('english', r.a_text), 'A') || setweight(to_tsvector('english', r.b_text), 'B')
    || setweight(to_tsvector('english', r.c_text), 'C') || setweight(to_tsvector('english', r.d_text), 'D'),
  r.doc_hash, now()
from jsonb_to_recordset(?::jsonb) as r(
  feelings text[], effects_source text, product_id text, handle text, title text, title_norm text, thumbnail text, brand text,
  brand_slugs text[], brand_names text[], brand_text text, category_handles text[], category_names text[],
  subcategory text, tier text, strain_type text, product_type text, product_type_slug text,
  size_keys text[], variants jsonb, sales_channel_ids text[], price_from numeric, price_to numeric, in_stock boolean, in_stock_sales_channel_ids text[],
  thc numeric, featured boolean, on_sale boolean, rating real, popularity integer, product_created_at timestamptz,
  meta_text text, name_text text, a_text text, b_text text, c_text text, d_text text, doc_hash text
)
on conflict (product_id) do update set
  feelings = excluded.feelings, effects_source = excluded.effects_source,
  handle = excluded.handle, title = excluded.title, title_norm = excluded.title_norm,
  thumbnail = excluded.thumbnail, brand = excluded.brand, brand_slugs = excluded.brand_slugs,
  brand_names = excluded.brand_names, brand_text = excluded.brand_text,
  category_handles = excluded.category_handles, category_names = excluded.category_names,
  subcategory = excluded.subcategory, tier = excluded.tier, strain_type = excluded.strain_type,
  product_type = excluded.product_type, product_type_slug = excluded.product_type_slug,
  size_keys = excluded.size_keys, variants = excluded.variants, sales_channel_ids = excluded.sales_channel_ids,
  price_from = excluded.price_from, price_to = excluded.price_to, in_stock = excluded.in_stock,
  in_stock_sales_channel_ids = excluded.in_stock_sales_channel_ids,
  thc = excluded.thc, featured = excluded.featured, on_sale = excluded.on_sale, rating = excluded.rating,
  popularity = excluded.popularity,
  product_created_at = excluded.product_created_at, meta_text = excluded.meta_text,
  name_text = excluded.name_text, tsv = excluded.tsv, doc_hash = excluded.doc_hash, refreshed_at = now()
where "${SEARCH_TABLE}".doc_hash is distinct from excluded.doc_hash
returning product_id`

export type RefreshResult = { total: number; changed: number; removed: number; ms: number }

let schemaReady: Promise<void> | null = null

/** Creates the extension, table and indexes when missing (the migration does the same). */
export function ensureSearchSchema(db: Db): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const exists = await queryRows(
        db,
        `select to_regclass('public."${SEARCH_TABLE}"') as t, to_regclass('public."${BUDGET_TABLE}"') as b`
      )
      if (exists[0]?.t && exists[0]?.b) {
        for (const statement of [...FEELINGS_SCHEMA_STATEMENTS, ...CHANNEL_STOCK_SCHEMA_STATEMENTS, ...VARIANT_SCHEMA_STATEMENTS]) await db.raw(statement)
        return
      }
      for (const statement of SCHEMA_STATEMENTS) {
        await db.raw(statement)
      }
    })().catch((error) => {
      schemaReady = null
      throw error
    })
  }
  return schemaReady
}

/** For tests. */
export function resetSchemaStateForTesting(): void {
  schemaReady = null
}

// The region the storefront prices "/us" pages with (`getRegion("us")`: the region holding the country "us"), when it
// charges USD. One public context for the whole index: search carries no per-request region.
const STOREFRONT_REGION_SQL = `
select r.id as storefront_region_id
from region r
join region_country rc on rc.region_id = r.id and rc.deleted_at is null
where rc.iso_2 = 'us' and r.deleted_at is null and lower(r.currency_code) = 'usd'
order by r.id
limit 1`

export async function searchPricingContext(db: Db): Promise<{ currency_code: "usd"; quantity: 1; region_id?: string }> {
  const [row] = await queryRows(db, STOREFRONT_REGION_SQL)
  const regionId = row?.storefront_region_id
  return { currency_code: "usd", quantity: 1, ...(typeof regionId === "string" && regionId ? { region_id: regionId } : {}) }
}

export async function loadRawProducts(db: Db): Promise<RawProduct[]> {
  const products = (await queryRows(db, RAW_PRODUCTS_SQL)) as RawProduct[]
  const ids = Array.from(new Set(products.flatMap((p) => (p.variants ?? []).flatMap((v) => v.price_set_id ? [v.price_set_id] : []))))
  if (ids.length && !db.calculatePrices) throw new Error("Search index requires Medusa pricing calculation")
  const prices = new Map<string, number | null>()
  // Search prices in the storefront's own public context: the region the storefront resolves for "us" (its only country
  // path) in USD, anonymous, quantity one, so a size the storefront and the catalog summary price through a region-bound
  // base price or a region-bound price list is priced (and so can be in stock) here too (review fix-audit8-catalog,
  // finding 3). With no such region the context is currency only, as before. Selection, including overlapping
  // sale/override lists, rules and dates, is Medusa's own.
  const context = await searchPricingContext(db)
  for (let i = 0; i < ids.length; i += 250) {
    const calculated = await db.calculatePrices!({ id: ids.slice(i, i + 250) }, { context })
    for (const price of calculated) prices.set(price.id, price.calculated_amount == null ? null : num(Number(price.calculated_amount)))
  }
  for (const product of products) {
    if (!product.variants) {
      product.in_stock = false
      continue
    }
    const amounts: number[] = []
    for (const variant of product.variants) {
      variant.price = variant.price_set_id ? prices.get(variant.price_set_id) ?? null : null
      if (variant.price !== null) amounts.push(variant.price)
      // A size with no calculated price cannot be added to a cart (the storefront drops it), so it never
      // makes the product in stock in any channel, whatever its stock (audit 8, finding 1).
      else variant.in_stock_channel_ids = []
    }
    product.in_stock_sales_channel_ids = Array.from(new Set(product.variants.flatMap((v) => v.in_stock_channel_ids))).sort()
    product.in_stock = product.in_stock_sales_channel_ids.length > 0
    product.price_from = amounts.length ? Math.min(...amounts) : null
    product.price_to = amounts.length ? Math.max(...amounts) : null
  }
  return products
}

export async function refreshSearchIndex(db: Db): Promise<RefreshResult> {
  const started = Date.now()
  await ensureSearchSchema(db)
  if (!db.transaction) throw new Error("Search index refresh requires a database transaction")
  return db.transaction(async (tx) => {
    // Every writer (boot, event and TTL, in every process) locks before reading the
    // catalog. Transaction ownership also releases the lock on failure or disconnect.
    await tx.raw("select pg_advisory_xact_lock(hashtext(?))", ["smart-search:index-refresh"])
    return refreshSearchIndexInTransaction(tx, started)
  })
}

async function refreshSearchIndexInTransaction(db: Db, started: number): Promise<RefreshResult> {
  const raws = await loadRawProducts(db)
  // a product linked to two strain profiles would repeat; keep one row per product
  const docs = Array.from(new Map(raws.map((r) => [r.id, buildDoc(r)])).values())
  let changed = 0
  const CHUNK = 250
  for (let i = 0; i < docs.length; i += CHUNK) {
    const chunk = docs.slice(i, i + CHUNK).map((d) => ({ ...d, doc_hash: docHash(d) }))
    const written = await queryRows(db, UPSERT_SQL, [JSON.stringify(chunk)])
    changed += written.length
  }
  const keep = docs.map((d) => d.product_id)
  const removedRows = await queryRows(
    db,
    `delete from "${SEARCH_TABLE}" where not (product_id = any(?::text[])) returning product_id`,
    [pgTextArray(keep)]
  )
  return { total: docs.length, changed, removed: removedRows.length, ms: Date.now() - started }
}
