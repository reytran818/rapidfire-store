import { scalarQuantity, totalQuantities } from "./quantities"
import { weightSize } from "../inventory/weight"
import { isPaidOrder, resolveOrderLines } from "../recommendations/orders"
import { prettifySlug, toNumber, toTime } from "../recommendations/normalize"
import type { Snapshot } from "../recommendations/types"
import {
  ABANDONED_CART_MIN_AGE_HOURS,
  ABANDONED_CART_WINDOW_DAYS,
  CATEGORY_FALLBACK_SHARE,
  CONFIDENCE_RULES,
  DEAD_STOCK_DAYS,
  HISTORY_WINDOW_DAYS,
  MIN_SEARCH_SOURCES,
  NEW_PRODUCT_DAYS,
  SERIES_WEEKS,
  SLOW_MOVER_COVER_DAYS,
  TREND_WINDOW_DAYS,
} from "./config"
import {
  buildDailySeries,
  classifyTrend,
  type Confidence,
  confidenceLevel,
  dailyStdDev,
  type DailySale,
  DAY_MS,
  dayKey,
  dayKeyFromNumber,
  dayNumber,
  dayOfWeekFactors,
  daysOfCover,
  ewmaVelocity,
  inferStockoutStart,
  inStockMask,
  planReorder,
  weekdayOf,
  zForServiceLevel,
} from "./engine"
import { describeItem } from "./reasons"
import { safeSearchText } from "./search-text"
import type {
  BuildForecastInput,
  CatalogProduct,
  ForecastFlag,
  ForecastItem,
  ForecastResult,
  ForecastSummary,
  WeekPoint,
} from "./types"

type ItemLink = { inventory_item_id: string; required_quantity: number }

type ItemContext = {
  id: string
  sku: string | null
  title: string
  products: CatalogProduct[]
  /** Smallest retail price per inventory unit across the sizes that use it. */
  unitPrice: number | null
  isPool: boolean
  divisor: number
  stocked: number
  reserved: number
  incoming: number
  sales: DailySale[]
  orderIds: Set<string>
  lastSaleDay: number | null
  abandonedUnits: number
}

function quantityUnit(ctx: ItemContext): string {
  return ctx.divisor === 2 ? "g" : ctx.isPool ? "pool units" : "units"
}

/** Display labels are not a proof that two inventory quantities are compatible. */
function quantityCompatibility(ctx: ItemContext): string {
  if (ctx.divisor === 2) return "grams"
  if (!ctx.isPool) return "count"

  // Every linked size must prove the same physical basis per pool unit.
  // Unknown, mixed or inconsistent pools keep item-local quantities.
  const isolated = `isolated-pool:${ctx.id}`
  let basis: string | null = null
  for (const product of ctx.products) {
    for (const variant of product.variants ?? []) {
      if (variant.manage_inventory === false) continue
      for (const link of linksOf(variant)) {
        if (link.inventory_item_id !== ctx.id) continue
        const title = variant.title?.trim() ?? ""
        const match = title.match(/^(\d+)\s+units?$/i)
        let size: number | null
        try {
          size = match ? Number(match[1]) : weightSize(title)
        } catch {
          return isolated
        }
        if (size === null || !Number.isSafeInteger(size) || size <= 0) return isolated
        const perUnit = size / link.required_quantity
        if (!Number.isSafeInteger(perUnit) || perUnit <= 0) return isolated
        // Legacy weight bases are half-grams per old pool unit, not grams of
        // demand. Equal bases may share; different bases cannot be summed.
        const key = `${match ? "shared-count" : "legacy-weight"}:${perUnit}`
        if (basis !== null && key !== basis) return isolated
        basis = key
      }
    }
  }
  return basis ?? isolated
}

function num(value: unknown, fallback = 0): number {
  return toNumber(value) ?? fallback
}

function positiveInt(value: unknown): number | null {
  const n = toNumber(value)
  return n !== null && n > 0 ? Math.floor(n) : null
}

/** Resolve supplier quantities into this item's forecast unit, never across dimensions. */
function supplierPack(value: unknown, unit: unknown, divisor: number, gramsPerLegacyUnit: number | null, compatibility: string): number | null {
  if (divisor === 2) {
    const legacy = positiveInt(value)
    const grams = unit === "g" ? toNumber(value)
      : unit === "legacy_pool_units" && legacy !== null && gramsPerLegacyUnit !== null ? legacy * gramsPerLegacyUnit : null
    if (grams === null || !(grams > 0) || !Number.isSafeInteger(grams * 2)) return null
    // Same rule as before conversion: a gram pack must be a whole number of legacy pool units.
    if (gramsPerLegacyUnit !== null && !Number.isSafeInteger(Math.round((grams / gramsPerLegacyUnit) * 1e9) / 1e9)) return null
    return grams
  }
  const weight = compatibility.match(/^legacy-weight:(\d+)$/)
  if (weight) {
    const gramsPerUnit = Number(weight[1]) / 2
    if (unit === "units") return null
    if (unit === "g") {
      const grams = toNumber(value)
      const count = grams === null ? null : grams / gramsPerUnit
      return count !== null && count > 0 && Number.isSafeInteger(count) ? count : null
    }
  }
  if (unit === "units" && compatibility !== "count" && !compatibility.startsWith("shared-count:")) return null
  if (unit !== "units" && unit !== "legacy_pool_units") return null
  const count = positiveInt(value)
  return count !== null && count > 0 && Number.isSafeInteger(count) ? count : null
}

function linksOf(variant: { inventory_items?: { inventory_item_id: string; required_quantity?: number | null }[] | null }): ItemLink[] {
  return (variant.inventory_items ?? [])
    .filter((l) => l?.inventory_item_id)
    .map((l) => ({ inventory_item_id: l.inventory_item_id, required_quantity: Math.max(1, num(l.required_quantity, 1)) }))
}

function brandSlugOf(product: CatalogProduct): string | null {
  return (product.strain_profile?.brands ?? []).filter(Boolean)[0] ?? null
}

function categoryOf(product: CatalogProduct) {
  const sorted = [...(product.categories ?? [])].sort((a, b) => ((a.handle ?? "") < (b.handle ?? "") ? -1 : 1))
  return sorted[0] ?? null
}

function isNative(product: CatalogProduct): boolean {
  const legacy = product.metadata?.legacy_id
  return !(typeof legacy === "string" && legacy)
}

/**
 * Builds the whole forecast from data already read from Medusa. Pure and
 * deterministic: the same input always gives the same output.
 *
 * Unit of forecasting: the inventory item at the warehouse (what is bought).
 * Shared-pool products are one item whose sizes each use `required_quantity`
 * pool units, so their velocity is in pool units.
 */
export function buildForecast(input: BuildForecastInput): ForecastResult {
  const { settings, now } = input
  const today = dayNumber(dayKey(now))
  // The last complete day: today's partial sales would read as a slowdown.
  const end = today - 1

  // ---- catalog: variants -> inventory items, items -> products ------------
  const variantLinks = new Map<string, ItemLink[]>()
  const productVariants = new Map<string, string[]>()
  const items = new Map<string, ItemContext>()
  const inventoryById = new Map(input.inventory.map((row) => [row.id, row]))

  const catalogProducts: Record<string, { id: string; title: string; variants: { id: string; denomination: number | null }[] }> = {}
  const legacyIds: Record<string, string> = {}

  for (const product of input.products) {
    catalogProducts[product.id] = {
      id: product.id,
      title: product.title,
      variants: (product.variants ?? []).map((v) => ({ id: v.id, denomination: toNumber(v.metadata?.denomination) })),
    }
    const legacy = product.metadata?.legacy_id
    if (typeof legacy === "string" && legacy) legacyIds[legacy] = product.id
    productVariants.set(product.id, (product.variants ?? []).map((v) => v.id))

    for (const variant of product.variants ?? []) {
      const links = variant.manage_inventory === false ? [] : linksOf(variant).map((link) => ({ ...link, required_quantity: link.required_quantity / (inventoryById.get(link.inventory_item_id)?.metadata?.stock_unit === "half_gram" ? 2 : 1) }))
      variantLinks.set(variant.id, links)
      if (product.status !== "published") continue
      const price = toNumber(variant.calculated_price?.calculated_amount)
      for (const link of links) {
        let ctx = items.get(link.inventory_item_id)
        if (!ctx) {
          const inv = inventoryById.get(link.inventory_item_id)
          const levels = (inv?.location_levels ?? []).filter(
            (l) => input.locationId === null || l.location_id === input.locationId
          )
          const divisor = inv?.metadata?.stock_unit === "half_gram" ? 2 : 1
          ctx = {
            id: link.inventory_item_id,
            sku: inv?.sku ?? null,
            title: inv?.title ?? variant.title ?? product.title,
            products: [],
            unitPrice: null,
            isPool: false,
            divisor,
            stocked: levels.reduce((a, l) => a + num(l.stocked_quantity) / divisor, 0),
            reserved: levels.reduce((a, l) => a + num(l.reserved_quantity) / divisor, 0),
            incoming: levels.reduce((a, l) => a + num(l.incoming_quantity) / divisor, 0),
            sales: [],
            orderIds: new Set(),
            lastSaleDay: null,
            abandonedUnits: 0,
          }
          items.set(link.inventory_item_id, ctx)
        }
        if (!ctx.products.includes(product)) ctx.products.push(product)
        if (link.required_quantity > 1) ctx.isPool = true
        if (price !== null && price > 0) {
          const perUnit = price / link.required_quantity
          ctx.unitPrice = ctx.unitPrice === null ? perUnit : Math.min(ctx.unitPrice, perUnit)
        }
      }
    }
  }
  // Pools are named "<handle>-pool"; a pool with a single size still is one.
  for (const ctx of items.values()) {
    if (ctx.sku?.endsWith("-pool")) ctx.isPool = true
  }

  const compatibility = new Map([...items.values()].map((ctx) => [ctx.id, quantityCompatibility(ctx)]))

  // ---- paid sales per item ----------------------------------------------
  const catalog = { products: catalogProducts, legacy_ids: legacyIds } as unknown as Pick<Snapshot, "products" | "legacy_ids">
  let historyStart: number | null = null
  let paidOrders = 0
  let unresolvedLines = 0
  const salesByUnit = new Map<string, DailySale[]>()

  for (const order of input.orders) {
    const created = toTime(order.created_at)
    if (!created) continue
    const day = dayNumber(dayKey(created))
    if (order.status !== "draft") historyStart = historyStart === null ? day : Math.min(historyStart, day)
    // Paid = completed payment collection or imported legacy_payment completed.
    // Cancelled-before-payment orders are unpaid, so they never count. An order
    // canceled AFTER payment was refunded or never shipped, so it is not demand
    // either (forecasting only: isPaidOrder itself is shared with recommendations).
    if (order.status === "canceled") continue
    if (!isPaidOrder(order)) continue
    paidOrders++
    for (const line of resolveOrderLines(order, catalog)) {
      let links: ItemLink[] | undefined = line.variant_id ? variantLinks.get(line.variant_id) : undefined
      if (!line.variant_id) {
        // Size unknown: only safe when every size draws on one pool; count the
        // smallest size (conservative).
        const variantIds = productVariants.get(line.product_id) ?? []
        const all = variantIds.flatMap((id) => variantLinks.get(id) ?? [])
        const distinct = new Set(all.map((l) => l.inventory_item_id))
        if (distinct.size === 1 && all.length) {
          links = [{ inventory_item_id: all[0].inventory_item_id, required_quantity: Math.min(...all.map((l) => l.required_quantity)) }]
        }
      }
      if (!links || links.length === 0) {
        unresolvedLines++
        continue
      }
      for (const link of links) {
        const ctx = items.get(link.inventory_item_id)
        const units = line.quantity * link.required_quantity
        if (!ctx) continue
        const unit = compatibility.get(ctx.id)!
        let unitSales = salesByUnit.get(unit)
        if (!unitSales) salesByUnit.set(unit, (unitSales = []))
        unitSales.push({ day, units })
        ctx.sales.push({ day, units })
        ctx.orderIds.add(order.id)
        ctx.lastSaleDay = ctx.lastSaleDay === null ? day : Math.max(ctx.lastSaleDay, day)
      }
    }
  }

  // ---- abandoned carts (lost demand signal) ------------------------------
  const cartCutoff = now - ABANDONED_CART_MIN_AGE_HOURS * 3_600_000
  const cartFloor = now - ABANDONED_CART_WINDOW_DAYS * DAY_MS
  let abandonedCarts = 0
  for (const cart of input.carts) {
    if (cart.completed_at) continue
    const touched = toTime(cart.updated_at)
    if (!touched || touched > cartCutoff || touched < cartFloor) continue
    let counted = false
    for (const line of cart.items ?? []) {
      if (!line.variant_id) continue
      const qty = Math.max(1, Math.floor(num(line.quantity, 1)))
      for (const link of variantLinks.get(line.variant_id) ?? []) {
        const ctx = items.get(link.inventory_item_id)
        if (!ctx) continue
        ctx.abandonedUnits += qty * link.required_quantity
        counted = true
      }
    }
    if (counted) abandonedCarts++
  }

  // ---- recorded stock observations --------------------------------------
  const recorded = new Map<string, Map<number, number>>()
  for (const obs of input.stockHistory) {
    let byDay = recorded.get(obs.inventory_item_id)
    if (!byDay) recorded.set(obs.inventory_item_id, (byDay = new Map()))
    byDay.set(dayNumber(obs.day), obs.available / (items.get(obs.inventory_item_id)?.divisor ?? 1))
  }

  // ---- windows -----------------------------------------------------------
  const windowStart = Math.max(end - HISTORY_WINDOW_DAYS + 1, historyStart ?? end + 1)
  // Each unit needs its own weekday pattern and evidence threshold. Grams,
  // count items and legacy pool units must never influence each other's cover.
  const dowByUnit = new Map<string, number[] | null>()
  for (const [unit, sales] of salesByUnit) {
    const series = buildDailySeries(windowStart, end, sales)
    dowByUnit.set(unit, windowStart <= end ? dayOfWeekFactors(series, windowStart) : null)
  }

  // ---- first pass: per-item history -------------------------------------
  type Pass = {
    ctx: ItemContext
    product: CatalogProduct
    start: number
    series: number[]
    mask: boolean[]
    velocity: ReturnType<typeof ewmaVelocity>
    inferred: boolean
    isNew: boolean
  }
  const passes: Pass[] = []
  for (const ctx of items.values()) {
    const product = [...ctx.products].sort((a, b) => (a.id < b.id ? -1 : 1))[0]
    ctx.products.sort((a, b) => (a.id < b.id ? -1 : 1))
    let start = windowStart
    const createdDay = toTime(product.created_at) ? dayNumber(dayKey(toTime(product.created_at))) : null
    if (isNative(product) && createdDay !== null) start = Math.max(start, createdDay)
    const series = start <= end ? buildDailySeries(start, end, ctx.sales) : []
    const available = ctx.stocked - ctx.reserved
    const byDay = recorded.get(ctx.id)
    let lastObservedInStock: number | null = null
    for (const [day, value] of byDay ?? []) {
      if (value > 0 && (lastObservedInStock === null || day > lastObservedInStock)) lastObservedInStock = day
    }
    const lastInStock =
      ctx.lastSaleDay === null ? lastObservedInStock : Math.max(ctx.lastSaleDay, lastObservedInStock ?? -Infinity)
    const inferredFrom = start <= end ? inferStockoutStart({ available, lastInStockDay: lastInStock, start }) : null
    const mask = inStockMask({ start, end, series, recorded: byDay, inferredOutFrom: inferredFrom })
    const velocity = ewmaVelocity(series, mask, settings.half_life_days)
    let inferred = false
    if (inferredFrom !== null) {
      for (let d = inferredFrom; d <= end; d++) {
        if (!byDay?.has(d) && !mask[d - start]) {
          inferred = true
          break
        }
      }
    }
    const isNew =
      isNative(product) && createdDay !== null && today - createdDay < NEW_PRODUCT_DAYS && ctx.sales.length === 0
    passes.push({ ctx, product, start, series, mask, velocity, inferred, isNew })
  }

  // Category average per quantity dimension (items observed in stock for 14+ days).
  const categoryTotals = new Map<string, { sum: number; count: number }>()
  for (const p of passes) {
    const catId = categoryOf(p.product)?.id
    const cat = catId ? `${catId}:${compatibility.get(p.ctx.id)}` : null
    if (!cat || p.velocity.in_stock_days < 14 || p.velocity.simple_rate === null) continue
    const t = categoryTotals.get(cat) ?? { sum: 0, count: 0 }
    t.sum += p.velocity.simple_rate
    t.count++
    categoryTotals.set(cat, t)
  }

  // ---- second pass: plan per item ---------------------------------------
  const out: ForecastItem[] = []
  for (const p of passes) {
    const { ctx, product, series, mask, velocity } = p
    const brandSlug = brandSlugOf(product)
    const brandName = brandSlug ? input.brandNames[brandSlug] ?? prettifySlug(brandSlug) : null
    const brandSettings = brandSlug ? settings.brands[brandSlug] : undefined
    const category = categoryOf(product)
    const available = ctx.stocked - ctx.reserved
    const position = available + ctx.incoming

    let dailyRate = velocity.daily_rate
    let rateSource: ForecastItem["rate_source"] = dailyRate === null ? "none" : "history"
    if (p.isNew && category) {
      const t = categoryTotals.get(`${category.id}:${compatibility.get(ctx.id)}`)
      if (t && t.count > 0) {
        dailyRate = (t.sum / t.count) * CATEGORY_FALLBACK_SHARE
        rateSource = "category_average"
      }
    }
    const sigma = dailyRate !== null && rateSource === "history" ? dailyStdDev(series, mask, dailyRate) : Math.sqrt(Math.max(dailyRate ?? 0, 0))

    const confidence: Confidence =
      rateSource === "category_average"
        ? "low"
        : confidenceLevel({ orders: ctx.orderIds.size, inStockDays: velocity.in_stock_days, units: velocity.units * ctx.divisor })

    const leadTime = brandSettings?.lead_time_days ?? settings.default_lead_time_days
    const inventoryMetadata = inventoryById.get(ctx.id)?.metadata
    const factor = toNumber(inventoryMetadata?.stock_conversion_factor)
    const gramsPerLegacyUnit = factor !== null && Number.isSafeInteger(factor) && factor > 0 ? factor / 2 : null
    // Newly converted product settings carry grams explicitly. Also support
    // pools converted before this marker existed, without rewriting stock.
    const productPackUnit = product.metadata?.reorder_pack_size_unit ?? (ctx.divisor === 2 && gramsPerLegacyUnit === null ? "g" : "legacy_pool_units")
    const metaPack = supplierPack(product.metadata?.reorder_pack_size, productPackUnit, ctx.divisor, gramsPerLegacyUnit, compatibility.get(ctx.id)!)
    const brandPackUnit = brandSettings?.pack_size_unit ?? "legacy_pool_units"
    const brandPackValue = brandSettings?.pack_size
    const brandPack = brandPackValue && (brandPackValue > 1 || brandSettings?.pack_size_unit !== undefined)
      ? supplierPack(brandPackValue, brandPackUnit, ctx.divisor, gramsPerLegacyUnit, compatibility.get(ctx.id)!) : null
    // Ambiguous legacy brand settings on a newly created gram pool, and count
    // settings on weight items, fall back to the product's own pack quantity.
    const packSize = brandPack ?? metaPack
    const metaThreshold = toNumber(product.metadata?.low_stock_threshold)
    const threshold = metaThreshold !== null && metaThreshold >= 0 ? metaThreshold : settings.default_low_stock_threshold

    const demandSeen = velocity.units > 0 || ctx.abandonedUnits > 0 || rateSource === "category_average"
    const cover = daysOfCover(available, dailyRate, dowByUnit.get(compatibility.get(ctx.id)!), today)
    const historyDays = series.length
    const daysSinceSale = ctx.lastSaleDay === null ? null : today - ctx.lastSaleDay
    const dead =
      available > 0 &&
      historyDays >= DEAD_STOCK_DAYS &&
      (daysSinceSale === null || daysSinceSale >= DEAD_STOCK_DAYS) &&
      !p.isNew
    const thresholdSource: ForecastItem["threshold_source"] = metaThreshold !== null && metaThreshold >= 0 ? "product" : "default"
    // The low-stock fallback needs evidence of demand (never suggest more of
    // something nobody asked for) and never applies to dead stock. The default
    // threshold also yields to the history when that says the stock on hand
    // lasts longer than SLOW_MOVER_COVER_DAYS; a threshold set on the product
    // by staff always applies.
    const thresholdApplies =
      demandSeen &&
      !dead &&
      (thresholdSource === "product" || cover === null || cover < SLOW_MOVER_COVER_DAYS)
    const plan = planReorder({
      dailyRate: dailyRate ?? 0,
      sigmaDaily: sigma,
      position,
      leadTimeDays: leadTime,
      coverageDays: settings.target_coverage_days,
      reviewDays: settings.review_period_days,
      serviceLevel: settings.service_level,
      packSize,
      conservative: confidence === "low",
      lowStockThreshold: thresholdApplies ? threshold : 0,
    })
    const thresholdTriggered = plan.needs_reorder && thresholdApplies && confidence === "low" && position <= threshold

    // Trend windows: last TREND_WINDOW_DAYS vs the same length before.
    const n = series.length
    const sumRange = (from: number, to: number) => {
      let units = 0
      let days = 0
      for (let i = Math.max(0, from); i < Math.min(n, to); i++) {
        units += series[i]
        if (mask[i]) days++
      }
      return { units, days }
    }
    const recent = sumRange(n - TREND_WINDOW_DAYS, n)
    const prior = sumRange(n - 2 * TREND_WINDOW_DAYS, n - TREND_WINDOW_DAYS)
    const trend = classifyTrend({
      recentUnits: recent.units,
      priorUnits: prior.units,
      recentInStockDays: recent.days,
      priorInStockDays: prior.days,
    })
    let outLast30 = 0
    for (let i = Math.max(0, n - 30); i < n; i++) if (!mask[i]) outLast30++

    const flags: ForecastFlag[] = []
    if (plan.needs_reorder) flags.push("needs_reorder")
    const stockoutRisk = available > 0 && cover !== null && cover < 7
    if (stockoutRisk) flags.push("stockout_risk")
    if (available > 0 && cover !== null && cover < leadTime + settings.review_period_days) flags.push("low_cover")
    if (dead) flags.push("dead_stock")
    if (!dead && available > 0 && cover !== null && cover > SLOW_MOVER_COVER_DAYS) flags.push("slow_mover")
    if (trend === "rising") flags.push("rising")
    if (trend === "falling") flags.push("falling")
    if (p.isNew) flags.push("new")
    if (available <= 0) flags.push("out_of_stock")
    if ((available <= 0 && demandSeen) || ctx.abandonedUnits > 0 || (outLast30 > 0 && velocity.units > 0)) {
      flags.push("lost_demand")
    }

    const unitPrice = ctx.unitPrice
    const retailValue = unitPrice !== null && available > 0 ? Math.round(unitPrice * available * 100) / 100 : null

    const item: ForecastItem = {
      inventory_item_id: ctx.id,
      sku: ctx.sku,
      item_title: ctx.title,
      product_id: product.id,
      product_title: product.title,
      product_handle: product.handle,
      product_ids: ctx.products.map((x) => x.id),
      brand: brandName,
      brand_slug: brandSlug,
      supplier: brandSettings?.supplier?.trim() || brandName || "No brand",
      category_id: category?.id ?? null,
      category_name: category?.name ?? null,
      is_pool: ctx.isPool,
      unit_label: quantityUnit(ctx),
      quantity_compatibility: compatibility.get(ctx.id)!,
      removed_quantity: (input.removals ?? []).filter((r) => {
        if (r.inventory_item_id !== ctx.id) return false
        const created = toTime(r.created_at)
        if (!created) return false
        const day = dayNumber(dayKey(created))
        return day >= p.start && day <= end
      }).reduce((sum, r) => {
        const inv = inventoryById.get(ctx.id)
        const converted = inv?.metadata?.stock_converted_at
        const legacy = r.created_at && converted && new Date(r.created_at).getTime() < new Date(String(converted)).getTime()
        const factor = legacy ? Number(inv?.metadata?.stock_conversion_factor ?? 1) : 1
        return sum + r.quantity * factor / ctx.divisor
      }, 0),
      stocked: ctx.stocked,
      reserved: ctx.reserved,
      available,
      incoming: ctx.incoming,
      position,
      units_sold: velocity.units,
      paid_orders: ctx.orderIds.size,
      last_sale_day: ctx.lastSaleDay === null ? null : dayKeyFromNumber(ctx.lastSaleDay),
      days_since_last_sale: daysSinceSale,
      history_days: historyDays,
      in_stock_days: velocity.in_stock_days,
      out_of_stock_days: velocity.out_of_stock_days,
      out_of_stock_days_30d: outLast30,
      stockout_inferred: p.inferred,
      daily_rate: dailyRate,
      weekly_rate: dailyRate === null ? null : dailyRate * 7,
      rate_source: rateSource,
      sigma_daily: sigma,
      days_of_cover: cover,
      lead_time_days: leadTime,
      lead_time_source: brandSettings?.lead_time_days !== undefined ? "brand" : "default",
      coverage_days: settings.target_coverage_days,
      review_days: settings.review_period_days,
      service_level: settings.service_level,
      safety_stock: plan.safety_stock,
      reorder_point: plan.reorder_point,
      order_up_to: plan.order_up_to,
      pack_size: packSize,
      low_stock_threshold: threshold,
      threshold_source: thresholdSource,
      threshold_triggered: thresholdTriggered,
      suggested_qty: plan.quantity,
      needs_reorder: plan.needs_reorder,
      trend,
      recent_units: recent.units,
      prior_units: prior.units,
      abandoned_cart_units: ctx.abandonedUnits,
      confidence,
      confidence_note: confidenceNote(confidence, ctx.orderIds.size, velocity.in_stock_days, velocity.units, rateSource),
      flags,
      unit_price: unitPrice === null ? null : Math.round(unitPrice * 100) / 100,
      retail_value: retailValue,
      reason: "",
      reasoning: [],
      weekly_series: weeklySeries(p.start, end, series, mask),
    }
    const text = describeItem(item, { z: zForServiceLevel(settings.service_level), halfLife: settings.half_life_days })
    item.reason = text.reason
    item.reasoning = text.reasoning
    out.push(item)
  }

  out.sort(compareForList)
  return { items: out, summary: summarise(out, input, { today, historyStart, end, paidOrders, unresolvedLines, abandonedCarts, dow: [...dowByUnit.values()].some((factors) => factors !== null) }) }
}

function confidenceNote(c: Confidence, orders: number, days: number, units: number, source: ForecastItem["rate_source"]): string {
  if (source === "category_average") return "New product: rate borrowed from its category, not its own sales."
  const base = `${orders} paid order${orders === 1 ? "" : "s"}, ${units} unit${units === 1 ? "" : "s"}, ${days} in-stock day${days === 1 ? "" : "s"}`
  if (c === "high") return `${base}.`
  const next = c === "low" ? CONFIDENCE_RULES.medium : CONFIDENCE_RULES.high
  return `${base}; ${c === "low" ? "medium" : "high"} needs ${next.orders} orders, ${next.units} units and ${next.in_stock_days} in-stock days.`
}

/** Weekly buckets (weeks start Monday) for the last SERIES_WEEKS weeks of the item's window. */
function weeklySeries(start: number, end: number, series: number[], mask: boolean[]): WeekPoint[] {
  if (start > end) return []
  const lastMonday = end - ((weekdayOf(end) + 6) % 7)
  const points: WeekPoint[] = []
  for (let w = SERIES_WEEKS - 1; w >= 0; w--) {
    const weekStart = lastMonday - w * 7
    if (weekStart + 6 < start) continue
    let units = 0
    let days = 0
    let inStock = 0
    for (let d = weekStart; d < weekStart + 7 && d <= end; d++) {
      if (d < start) continue
      days++
      units += series[d - start]
      if (mask[d - start]) inStock++
    }
    points.push({ week_start: dayKeyFromNumber(weekStart), units, days, in_stock_days: inStock })
  }
  return points
}

const CONFIDENCE_ORDER: Record<Confidence, number> = { high: 0, medium: 1, low: 2 }

/** Default order: reorder now first, then least cover, then confidence, then title. */
export function compareForList(a: ForecastItem, b: ForecastItem): number {
  if (a.needs_reorder !== b.needs_reorder) return a.needs_reorder ? -1 : 1
  const ca = a.days_of_cover ?? Number.POSITIVE_INFINITY
  const cb = b.days_of_cover ?? Number.POSITIVE_INFINITY
  if (ca !== cb) return ca - cb
  if (a.confidence !== b.confidence) return CONFIDENCE_ORDER[a.confidence] - CONFIDENCE_ORDER[b.confidence]
  const t = a.product_title.localeCompare(b.product_title)
  return t !== 0 ? t : a.inventory_item_id < b.inventory_item_id ? -1 : 1
}

function summarise(
  items: ForecastItem[],
  input: BuildForecastInput,
  ctx: {
    today: number
    historyStart: number | null
    end: number
    paidOrders: number
    unresolvedLines: number
    abandonedCarts: number
    dow: boolean
  }
): ForecastSummary {
  const count = (flag: ForecastFlag) => items.filter((i) => i.flags.includes(flag)).length
  const value = (flag: ForecastFlag) =>
    Math.round(items.filter((i) => i.flags.includes(flag)).reduce((a, i) => a + (i.retail_value ?? 0), 0) * 100) / 100
  const confidence: Record<Confidence, number> = { low: 0, medium: 0, high: 0 }
  const reorderConfidence: Record<Confidence, number> = { low: 0, medium: 0, high: 0 }
  for (const i of items) {
    confidence[i.confidence]++
    if (i.needs_reorder) reorderConfidence[i.confidence]++
  }

  const brands = new Map<string, ForecastSummary["brands"][number]>()
  const brandItems = new Map<string, ForecastItem[]>()
  for (const i of items) {
    if (!i.needs_reorder) continue
    const key = i.brand_slug ?? "-"
    const group = brandItems.get(key) ?? []
    group.push(i)
    brandItems.set(key, group)
  }
  for (const [key, group] of brandItems) {
    const quantities = totalQuantities(group, (item) => item.suggested_qty)
    brands.set(key, { slug: group[0].brand_slug, name: group[0].brand ?? "No brand", needs_reorder: group.length,
      quantities, suggested_units: scalarQuantity(quantities) })
  }

  // Counts use every row. The listed text is for staff and the AI, so it is
  // customer-typed text reduced to safe characters, with names, addresses,
  // emails and phone numbers dropped, and only text seen from 2+ sources.
  const searchByQuery = new Map<string, { query: string; searches: number; zero_result: number; sources: Set<string> }>()
  let zero = 0
  let low = 0
  const searchFloor = ctx.today - 30
  for (const row of input.searchDemand) {
    if (dayNumber(row.day) < searchFloor) continue
    zero += row.zero_result
    low += row.low_result
    const safe = safeSearchText(row.query)
    if (!safe) continue
    const s = searchByQuery.get(safe) ?? { query: safe, searches: 0, zero_result: 0, sources: new Set<string>() }
    s.searches += row.searches
    s.zero_result += row.zero_result
    for (const h of row.sources ?? []) s.sources.add(h)
    searchByQuery.set(safe, s)
  }
  const topSearches = [...searchByQuery.values()]
    .filter((s) => s.sources.size >= MIN_SEARCH_SOURCES)
    .sort((a, b) => b.zero_result - a.zero_result || b.searches - a.searches || (a.query < b.query ? -1 : 1))
    .slice(0, 10)
    .map((s) => ({ query: s.query, searches: s.searches, zero_result: s.zero_result, sources: s.sources.size }))

  const stockoutItems = items.filter((i) => i.flags.includes("out_of_stock") && i.flags.includes("lost_demand"))
  // Out-of-stock days in the last 30 days, for items with some demand.
  let stockoutDays30 = 0
  for (const i of items) {
    if (i.units_sold > 0 || i.abandoned_cart_units > 0) stockoutDays30 += i.out_of_stock_days_30d
  }

  const suggested = totalQuantities(items, (i) => i.suggested_qty)
  const abandoned = totalQuantities(items, (i) => i.abandoned_cart_units)
  const sold = totalQuantities(items, (i) => i.units_sold)
  const historyDays = ctx.historyStart === null ? 0 : Math.max(0, ctx.end - ctx.historyStart + 1)
  return {
    quantity_totals: { suggested, abandoned, sold },
    built_at: new Date(input.now).toISOString(),
    today: dayKeyFromNumber(ctx.today),
    items: items.length,
    products: new Set(items.map((i) => i.product_id)).size,
    needs_reorder: count("needs_reorder"),
    stockout_risk_7d: count("stockout_risk"),
    low_cover: count("low_cover"),
    slow_movers: count("slow_mover"),
    dead_stock: count("dead_stock"),
    dead_never_sold: items.filter((i) => i.flags.includes("dead_stock") && i.units_sold === 0 && i.last_sale_day === null).length,
    items_with_sales: items.filter((i) => i.units_sold > 0).length,
    rising: count("rising"),
    falling: count("falling"),
    new_products: count("new"),
    out_of_stock_with_demand: stockoutItems.length,
    slow_mover_value: value("slow_mover"),
    dead_stock_value: value("dead_stock"),
    suggested_units: scalarQuantity(suggested),
    confidence,
    reorder_confidence: reorderConfidence,
    lost_demand: {
      stockout_items: stockoutItems.length,
      stockout_days_30d: stockoutDays30,
      abandoned_carts: ctx.abandonedCarts,
      abandoned_cart_units: scalarQuantity(abandoned),
      zero_result_searches: zero,
      low_result_searches: low,
      top_searches: topSearches,
    },
    history: {
      start_day: ctx.historyStart === null ? null : dayKeyFromNumber(ctx.historyStart),
      days: historyDays,
      paid_orders: ctx.paidOrders,
      units: scalarQuantity(sold),
      unresolved_lines: ctx.unresolvedLines,
      day_of_week_active: ctx.dow,
    },
    brands: [...brands.values()].sort((a, b) => b.needs_reorder - a.needs_reorder || a.name.localeCompare(b.name)),
  }
}
