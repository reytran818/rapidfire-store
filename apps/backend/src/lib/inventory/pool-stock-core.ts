import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { cartMoneyHeldAtCompletion } from "../pricing-rules/guard"

// Shared-pool stock: the rule and the reads behind it (guard in cart-pool-stock.ts, alerts in oversold-order.ts).
//
// Medusa 2.21.2 reserves cart lines like this (core-flows prepareConfirmInventoryInput, reserveInventoryStep, inventory
// module createReservationItems_): for each line and each inventory item it draws on, the location is the FIRST stock
// location of the cart's sales channel whose availability (stocked minus reserved) covers that line ALONE, else the
// first location holding a level; the line is then compared with that level alone, and the lines are summed after.
// Nothing compares the sum. poolProblems models exactly that choice so the guard agrees with reservation.

export type PoolLine = {
  id: string
  quantity: number | string
  product_title?: string | null
  metadata?: Record<string, unknown> | null
  variant?: {
    manage_inventory?: boolean | null
    allow_backorder?: boolean | null
    inventory_items?: Array<{ inventory_item_id: string; required_quantity: number | string }> | null
  } | null
}

export type LocationLevel = { location_id: string; available: number; stocked: number }

/** One reservation_item row. Order lines are the line_item_id of an order's reservations. */
export type ReservationRow = {
  id: string
  line_item_id: string | null
  inventory_item_id: string
  location_id: string
  quantity: number | string
  created_at: string | Date
}

/**
 * alone: one line asks for more than any single location holds (Medusa refuses it when it reserves).
 * sum: every line fits alone but together they pass what their location holds (Medusa accepts it: the bug).
 * negative: the order's own reservation took its location past the stock (see ownEffectProblems).
 * no_level: a managed, non-backorder item has no level at any stock location of the cart's channel (Medusa refuses to reserve it).
 */
export type PoolProblem = {
  kind: "alone" | "sum" | "negative" | "no_level"
  inventory_item_id: string
  titles: string[]
  demand: number
  available: number
}

type Draw = { lineId: string; title: string | null; demand: number }

/**
 * The draws of every line that Medusa checks: managed variants only, and a variant that itself allows backorder is left out
 * (Medusa skips its availability check). Whether a POOL is judged at all is decided per pool, not per cart: see
 * `backorderItems` below.
 */
function analyze(lines: PoolLine[]): Map<string, Draw[]> {
  const draws = new Map<string, Draw[]>()
  for (const line of lines) {
    const variant = line.variant
    if (!variant?.manage_inventory || variant.allow_backorder) {
      continue
    }
    for (const link of variant.inventory_items ?? []) {
      const list = draws.get(link.inventory_item_id) ?? []
      list.push({ lineId: line.id, title: line.product_title?.trim() || null, demand: Number(link.required_quantity) * Number(line.quantity) })
      draws.set(link.inventory_item_id, list)
    }
  }
  return draws
}

function titlesOf(draws: Draw[]): string[] {
  return [...new Set(draws.map((d) => d.title).filter((t): t is string => !!t))]
}

/**
 * Problems for a cart that has NOT reserved yet. An item with no level at the channel is a `no_level` problem (Medusa 2.21.2
 * falls back to every channel location and ensureInventoryLevels then throws on the missing level, so no order is placed), and a
 * pool in `backorderItems` is skipped: the set of inventory items that ANY variant allowing backorder is linked to, whatever is in the
 * cart. Going below zero is what such a variant is for, so the pool is not judged, and a shopper cannot switch the check off
 * (or on) for the other sizes by what they add. Our importers and the listing assistant write allow_backorder false on every
 * variant, so such a pool exists only if staff turn the setting on in the admin.
 */
export function poolProblems(lines: PoolLine[], levels: Map<string, LocationLevel[]>, backorderItems: ReadonlySet<string> = new Set()): PoolProblem[] {
  const problems: PoolProblem[] = []
  const byItem = analyze(lines)
  for (const [itemId, draws] of byItem) {
    const where = levels.get(itemId) ?? []
    if (backorderItems.has(itemId)) {
      continue
    }
    if (!where.length) {
      problems.push({ kind: "no_level", inventory_item_id: itemId, titles: titlesOf(draws), demand: draws.reduce((sum, d) => sum + d.demand, 0), available: 0 })
      continue
    }
    const placed = new Map<string, Draw[]>()
    for (const draw of draws) {
      const home = where.find((l) => l.available >= draw.demand)
      if (!home) {
        problems.push({ kind: "alone", inventory_item_id: itemId, titles: titlesOf([draw]), demand: draw.demand, available: Math.max(...where.map((l) => l.available)) })
        continue
      }
      placed.set(home.location_id, [...(placed.get(home.location_id) ?? []), draw])
    }
    for (const [locationId, there] of placed) {
      const demand = there.reduce((sum, d) => sum + d.demand, 0)
      const available = where.find((l) => l.location_id === locationId)?.available ?? 0
      if (demand > available) {
        problems.push({ kind: "sum", inventory_item_id: itemId, titles: titlesOf(there), demand, available })
      }
    }
  }
  return problems
}

const timeOf = (value: string | Date) => new Date(value).getTime()

/**
 * Problems for an order that already holds its reservation, judged by the order's OWN effect and only at the location it
 * reserved from: at that location, the stock minus every other reservation made at or before this order's first one,
 * against this order's reserved total. An honest order is therefore not blamed when a later cart (a paid racer, a recount)
 * pushed the pool below zero afterwards. Reservations of orders since fulfilled or canceled are gone and stocked already
 * moved with them, so they do not distort it. An order with no reservation left (fulfilled) has nothing to judge.
 */
export function ownEffectProblems(
  lines: PoolLine[],
  reservations: ReservationRow[],
  levels: Map<string, LocationLevel[]>,
  backorderItems: ReadonlySet<string> = new Set()
): PoolProblem[] {
  const problems: PoolProblem[] = []
  const byItem = analyze(lines)
  for (const [itemId, draws] of byItem) {
    if (backorderItems.has(itemId)) {
      continue
    }
    const lineIds = new Set(draws.map((d) => d.lineId))
    const forItem = reservations.filter((r) => r.inventory_item_id === itemId)
    const own = forItem.filter((r) => r.line_item_id && lineIds.has(r.line_item_id))
    for (const locationId of new Set(own.map((r) => r.location_id))) {
      const mine = own.filter((r) => r.location_id === locationId)
      const ownQty = mine.reduce((sum, r) => sum + Number(r.quantity), 0)
      const first = Math.min(...mine.map((r) => timeOf(r.created_at)))
      const stocked = levels.get(itemId)?.find((l) => l.location_id === locationId)?.stocked
      if (stocked === undefined) {
        continue
      }
      const before = forItem
        .filter((r) => r.location_id === locationId && !(r.line_item_id && lineIds.has(r.line_item_id)) && timeOf(r.created_at) <= first)
        .reduce((sum, r) => sum + Number(r.quantity), 0)
      if (before + ownQty > stocked) {
        problems.push({ kind: "negative", inventory_item_id: itemId, titles: titlesOf(draws), demand: ownQty, available: stocked - before - ownQty })
      }
    }
  }
  return problems
}

function joinNames(names: string[]): string {
  if (!names.length) return "this product"
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

export function problemNames(problems: PoolProblem[]): string {
  return joinNames([...new Set(problems.flatMap((p) => p.titles))])
}

/** Shopper wording: factual, names the product, offers a way out, no numbers and no scarcity language. */
export function poolShortMessage(problems: PoolProblem[]): string {
  const names = problemNames(problems)
  if (problems.some((p) => p.kind === "sum" || p.kind === "negative")) {
    return `The sizes in your cart add up to more than we have of ${names}. Please lower a quantity or remove one, and try again.`
  }
  return `The quantity of ${names} in your cart is more than we have. Please lower the quantity or remove it, and try again.`
}

type SessionLike = { provider_id?: string | null; status?: string | null; data?: Record<string, unknown> | null } | null

/** Shared completion boundary for stock, Deals & fees and store credit. */
export function holdsMoneyAtCompletion(sessions: SessionLike[] | null | undefined): boolean {
  return cartMoneyHeldAtCompletion(sessions)
}

type Query = { graph(args: Record<string, unknown>): Promise<{ data: unknown[] }> }
type Resolver = Pick<MedusaContainer, "resolve">

/** A failed read. `sessions` holds the cart's payment sessions when they were read before the failure, else null. */
export class PoolStockReadError extends Error {
  constructor(message: string, readonly sessions: SessionLike[] | null) {
    super(message)
  }
}

export type PoolStock = {
  /** Inventory items (of this cart's or order's lines) that any variant allowing backorder is linked to. */
  backorderItems: Set<string>
  completed_at: unknown
  metadata: Record<string, unknown> | null
  custom_display_id: unknown
  sessions: SessionLike[]
  lines: PoolLine[]
  levels: Map<string, LocationLevel[]>
}

const VARIANT_FIELDS = [
  "items.id",
  "items.quantity",
  "items.product_title",
  "items.metadata",
  "items.variant.manage_inventory",
  "items.variant.allow_backorder",
  "items.variant.inventory_items.inventory_item_id",
  "items.variant.inventory_items.required_quantity",
]

/**
 * Reads a cart or an order with its lines and, for every inventory item they draw on, the availability at each stock
 * location of the sales channel (the set Medusa reserves from, in the order the levels come back). Throws when a read
 * fails; callers decide what a failed read means.
 */
export async function loadPoolStock(container: Resolver, source: { entity: "cart" | "order"; id: string }): Promise<PoolStock | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const isOrder = source.entity === "order"
  const fields = [
    "id",
    "sales_channel_id",
    "metadata",
    ...(isOrder ? ["custom_display_id", "items.detail.quantity"] : ["completed_at", "payment_collection.payment_sessions.*"]),
    ...VARIANT_FIELDS,
  ]
  let row: RawRow | undefined
  try {
    row = (await query.graph({ entity: source.entity, fields, filters: { id: source.id } })).data[0] as RawRow | undefined
  } catch (error) {
    throw new PoolStockReadError((error as Error).message, null)
  }
  if (!row) {
    return null
  }
  const sessions = row.payment_collection?.payment_sessions ?? []
  const stock: PoolStock = {
    completed_at: row.completed_at ?? null,
    metadata: row.metadata ?? null,
    custom_display_id: row.custom_display_id ?? null,
    sessions,
    lines: (row.items ?? []).map((i) => ({ ...i, quantity: i.quantity ?? i.detail?.quantity ?? 0 })),
    levels: new Map<string, LocationLevel[]>(),
    backorderItems: new Set<string>(),
  }
  const itemIds = [
    ...new Set(stock.lines.flatMap((l) => (l.variant?.manage_inventory ? (l.variant.inventory_items ?? []).map((x) => x.inventory_item_id) : []))),
  ]
  if (!itemIds.length) {
    return stock
  }
  try {
    const channel = await query.graph({ entity: "sales_channel", fields: ["id", "stock_locations.id"], filters: { id: row.sales_channel_id } })
    const locationIds = ((channel.data[0] as { stock_locations?: Array<{ id: string }> | null } | undefined)?.stock_locations ?? []).map((l) => l.id)
    if (!locationIds.length) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "the sales channel has no stock location")
    }
    const linked = await query.graph({ entity: "inventory_item", fields: ["id", "variants.id", "variants.allow_backorder"], filters: { id: itemIds } })
    for (const item of linked.data as Array<{ id: string; variants?: Array<{ allow_backorder?: boolean | null }> | null }>) {
      if ((item.variants ?? []).some((v) => v?.allow_backorder)) {
        stock.backorderItems.add(item.id)
      }
    }
    const read = await query.graph({
      entity: "inventory_level",
      fields: ["inventory_item_id", "location_id", "stocked_quantity", "reserved_quantity"],
      filters: { inventory_item_id: itemIds, location_id: locationIds },
    })
    const rows = read.data as Array<{ inventory_item_id: string; location_id: string; stocked_quantity: unknown; reserved_quantity: unknown }>
    for (const itemId of itemIds) {
      const perLocation = locationIds
        .map((locationId) => rows.find((r) => r.inventory_item_id === itemId && r.location_id === locationId))
        .filter((r): r is NonNullable<typeof r> => !!r)
        .map((r) => ({ location_id: r.location_id, available: Number(r.stocked_quantity) - Number(r.reserved_quantity), stocked: Number(r.stocked_quantity) }))
      if (perLocation.length) {
        stock.levels.set(itemId, perLocation)
      }
    }
  } catch (error) {
    throw new PoolStockReadError((error as Error).message, sessions)
  }
  return stock
}

type RawRow = {
  sales_channel_id?: string | null
  completed_at?: unknown
  metadata?: Record<string, unknown> | null
  custom_display_id?: unknown
  payment_collection?: { payment_sessions?: SessionLike[] | null } | null
  items?: Array<PoolLine & { detail?: { quantity?: number | string | null } | null }> | null
}

const PAGE = 500

/** Every reservation row for these inventory items, read in pages (no cap). */
async function loadReservations(container: Resolver, itemIds: string[]): Promise<ReservationRow[]> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const rows: ReservationRow[] = []
  for (let skip = 0; ; skip += PAGE) {
    const { data } = await query.graph({
      entity: "reservation_item",
      fields: ["id", "line_item_id", "inventory_item_id", "location_id", "quantity", "created_at"],
      filters: { inventory_item_id: itemIds },
      pagination: { skip, take: PAGE, order: { created_at: "ASC" } },
    })
    rows.push(...(data as ReservationRow[]))
    if (data.length < PAGE) {
      return rows
    }
  }
}

export type OrderEffect = { stock: PoolStock | null; hasReservations: boolean; problems: PoolProblem[] }

/**
 * Reads an order and the reservations of the pools it draws on and judges its own effect (ownEffectProblems). Throws a
 * PoolStockReadError when a read fails. `stock` is null when the order does not exist.
 */
export async function orderOwnEffect(container: Resolver, orderId: string): Promise<OrderEffect> {
  const stock = await loadPoolStock(container, { entity: "order", id: orderId })
  if (!stock) {
    return { stock: null, hasReservations: false, problems: [] }
  }
  const itemIds = [...stock.levels.keys()]
  if (!itemIds.length) {
    return { stock, hasReservations: false, problems: [] }
  }
  let reservations: ReservationRow[]
  try {
    reservations = await loadReservations(container, itemIds)
  } catch (error) {
    throw new PoolStockReadError((error as Error).message, null)
  }
  const lineIds = new Set(stock.lines.map((l) => l.id))
  return {
    stock,
    hasReservations: reservations.some((r) => !!r.line_item_id && lineIds.has(r.line_item_id)),
    problems: ownEffectProblems(stock.lines, reservations, stock.levels, stock.backorderItems),
  }
}

/** The order a cart became, from the order_cart link Medusa writes in the same step as the reservations; null if not there yet. */
export async function orderIdOfCart(container: Resolver, cartId: string): Promise<string | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const { data } = await query.graph({ entity: "order_cart", fields: ["order_id"], filters: { cart_id: cartId } })
  return (data[0] as { order_id?: string } | undefined)?.order_id ?? null
}
