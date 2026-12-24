import { storeHasOrders } from "./store-has-orders"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createPriceListPricesWorkflow,
  createPriceListsWorkflow,
  removePriceListPricesWorkflow,
  updatePriceListPricesWorkflow,
  updatePriceListsWorkflow,
} from "@medusajs/medusa/core-flows"

// Sale prices ------------------------------------------------------------------
//
// The old app stored a per-size sale price (Convex `salePriceByDenomination`),
// which the catalog sync writes to `variant.metadata.sale_price` (dollars).
// Metadata is not something Medusa prices from, so showing it without charging
// it was a pricing integrity bug. This file keeps ONE Medusa price list of type
// `sale` ("Rapid Fire sale", active, USD, no rules) equal to that data:
// a price for every variant whose sale_price is positive and lower than its
// regular price. Medusa then returns calculated_price = sale and
// original_price = regular (calculated_price.price_list_type = "sale"), and
// carts charge the sale price.
//
// Metadata is legacy import data only. After launch, staff manage sale prices in
// the admin (Pricing -> price lists); the next run of this sync (catalog import
// or src/scripts/sync-sale-prices.ts) resets the list to the metadata.
//
// Which list is ours: the one with metadata.system = "rapidfire-sale", never a
// list found by title. Two marked lists: the oldest is used, a warning is
// reported, the others are never edited.

export const SALE_PRICE_LIST_TITLE = "Rapid Fire sale"
export const SALE_PRICE_LIST_MARKER = "rapidfire-sale"
export const SALE_CURRENCY = "usd"
// Price rows carry no metadata, so the list records which variants' prices the
// import created (`metadata.import_variant_ids`). A price on any other variant
// was added by staff and is never removed or edited by the sync.
export const IMPORT_VARIANT_IDS_KEY = "import_variant_ids"

const SALE_PRICE_LIST_DESCRIPTION =
  "Per-size sale prices carried over from the old store (variant.metadata.sale_price). Edit prices here."

export type SaleVariantInput = {
  id: string
  // variant.metadata.sale_price as stored (number, numeric string, null, ...).
  sale_price: unknown
  // The price a shopper pays without any price list: USD, no rules, no price
  // list, no quantity tiers. null when the variant has none.
  regular_amount: number | null
}

export type ExistingSalePrice = {
  id: string
  variant_id: string | null
  amount: number
  currency_code: string
}

export type SalePriceCreate = {
  variant_id: string
  amount: number
  currency_code: string
}

export type SalePriceUpdate = SalePriceCreate & { id: string }

export type SalePricePlan = {
  create: SalePriceCreate[]
  update: SalePriceUpdate[]
  remove: string[]
  unchanged: number
  // Variants with a positive sale_price that cannot be sold at it.
  ignored_not_lower: number
  ignored_no_regular_price: number
  ignored_variant_ids: string[]
  // Existing prices left alone because staff added them (variant not owned by the import).
  kept_staff: number
  // Variant ids of those kept rows (so staff can delete an ended sale once).
  kept_staff_variant_ids: string[]
  // Variants the import now manages (a sale_price on file): the new ownership record.
  managed_variant_ids: string[]
}

export type SalePriceSyncResult = {
  price_list_id: string | null
  price_list_created: boolean
  // Variants that end up on sale (prices in the list for the data).
  on_sale: number
  created: number
  updated: number
  removed: number
  unchanged: number
  ignored: number
  ignored_not_lower: number
  ignored_no_regular_price: number
  // Set when the list was left alone because it is not in the expected state.
  warnings: string[]
}

const cents = (amount: number) => Math.round(amount * 100)

/**
 * A usable sale price: a finite number above 0 (numeric strings are accepted
 * because metadata is free-form JSON), rounded to cents. null otherwise.
 */
export function parseSalePrice(value: unknown): number | null {
  let n: number
  if (typeof value === "number") {
    n = value
  } else if (typeof value === "string" && value.trim() !== "") {
    n = Number(value)
  } else {
    return null
  }
  if (!Number.isFinite(n) || n <= 0) {
    return null
  }
  const rounded = cents(n) / 100
  return rounded > 0 ? rounded : null
}

/**
 * Pure diff between the data and the price list. `desired` is one price per
 * variant (the lowest wins if the input repeats a variant); every existing
 * price that does not match is updated, and every one that has no place
 * (variant no longer on sale, duplicate for a variant, another currency, a
 * variant that no longer exists) is removed. Running it again on the result
 * yields an empty plan.
 */
export function planSalePrices(
  variants: SaleVariantInput[],
  existing: ExistingSalePrice[],
  // Variants whose list price the import created earlier. Omitted = the import
  // owns every price (pure-plan callers only; syncSalePrices always passes it).
  owned?: ReadonlySet<string>
): SalePricePlan {
  const desired = new Map<string, number>()
  const ignoredIds: string[] = []
  let notLower = 0
  let noRegular = 0

  for (const v of variants) {
    const sale = parseSalePrice(v.sale_price)
    if (sale === null) {
      continue
    }
    if (v.regular_amount === null || !(v.regular_amount > 0)) {
      noRegular++
      ignoredIds.push(v.id)
      continue
    }
    if (cents(sale) >= cents(v.regular_amount)) {
      notLower++
      ignoredIds.push(v.id)
      continue
    }
    const current = desired.get(v.id)
    desired.set(v.id, current === undefined ? sale : Math.min(current, sale))
  }

  const plan: SalePricePlan = {
    create: [],
    update: [],
    remove: [],
    unchanged: 0,
    ignored_not_lower: notLower,
    ignored_no_regular_price: noRegular,
    ignored_variant_ids: ignoredIds,
    kept_staff: 0,
    kept_staff_variant_ids: [],
    managed_variant_ids: [...desired.keys()].sort(),
  }

  const kept = new Set<string>()
  for (const price of existing) {
    const variantId = price.variant_id
    if (variantId && owned && !owned.has(variantId) && !desired.has(variantId)) {
      plan.kept_staff++
      if (!plan.kept_staff_variant_ids.includes(variantId)) plan.kept_staff_variant_ids.push(variantId)
      continue
    }
    const want = variantId ? desired.get(variantId) : undefined
    if (
      !variantId ||
      want === undefined ||
      kept.has(variantId) ||
      price.currency_code.toLowerCase() !== SALE_CURRENCY
    ) {
      plan.remove.push(price.id)
      continue
    }
    kept.add(variantId)
    if (cents(Number(price.amount)) === cents(want)) {
      plan.unchanged++
    } else {
      plan.update.push({
        id: price.id,
        variant_id: variantId,
        amount: want,
        currency_code: SALE_CURRENCY,
      })
    }
  }

  for (const [variantId, amount] of desired) {
    if (!kept.has(variantId)) {
      plan.create.push({
        variant_id: variantId,
        amount,
        currency_code: SALE_CURRENCY,
      })
    }
  }
  return plan
}

export function onSaleCount(plan: SalePricePlan): number {
  return plan.create.length + plan.update.length + plan.unchanged
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size))
  }
  return out
}

const BATCH = 100

type PriceRow = {
  amount?: unknown
  currency_code?: string | null
  price_list_id?: string | null
  rules_count?: number | null
  min_quantity?: unknown
  max_quantity?: unknown
}

// The regular price: USD, outside any price list, no rules (region, customer
// group, ...) and no quantity tier.
function regularAmount(prices: PriceRow[] | undefined): number | null {
  const regular = (prices ?? []).filter(
    (p) =>
      p.currency_code?.toLowerCase() === SALE_CURRENCY &&
      !p.price_list_id &&
      !p.rules_count &&
      (p.min_quantity === null || p.min_quantity === undefined) &&
      (p.max_quantity === null || p.max_quantity === undefined)
  )
  if (!regular.length) {
    return null
  }
  // Defensive: more than one candidate would be a data error; the lowest is
  // what Medusa's pricing would pick, so the comparison stays honest.
  return Math.min(...regular.map((p) => Number(p.amount)))
}

type PriceListRow = {
  id: string
  title?: string | null
  type?: string | null
  status?: string | null
  rules_count?: number | null
  starts_at?: unknown
  ends_at?: unknown
  created_at?: unknown
  metadata?: Record<string, unknown> | null
}

const createdAtMs = (l: PriceListRow): number => {
  const t = l.created_at ? new Date(l.created_at as string).getTime() : NaN
  return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER
}

/**
 * The list this sync owns: the one carrying the system marker
 * (`metadata.system = "rapidfire-sale"`), never one found by title (staff may
 * have made their own list with the same name). With more than one marked
 * list the OLDEST is used (created_at, then id) and the others are reported
 * and never touched.
 */
export function pickSalePriceList(lists: PriceListRow[]): {
  list: PriceListRow | null
  warnings: string[]
} {
  const warnings: string[] = []
  const marked = lists
    .filter((l) => l.metadata?.system === SALE_PRICE_LIST_MARKER)
    .sort((a, b) => createdAtMs(a) - createdAtMs(b) || a.id.localeCompare(b.id))
  if (marked.length > 1) {
    warnings.push(
      `${marked.length} price lists carry the "${SALE_PRICE_LIST_MARKER}" marker; using the oldest (${marked[0].id}) ` +
        `and leaving ${marked
          .slice(1)
          .map((l) => l.id)
          .join(", ")} untouched`
    )
  }
  if (!marked.length) {
    const titled = lists.filter((l) => l.title === SALE_PRICE_LIST_TITLE)
    if (titled.length) {
      warnings.push(
        `${titled.length} price list(s) are titled "${SALE_PRICE_LIST_TITLE}" but carry no "${SALE_PRICE_LIST_MARKER}" marker; ` +
          `they are not managed by this sync (${titled.map((l) => l.id).join(", ")})`
      )
    }
  }
  return { list: marked[0] ?? null, warnings }
}

async function findSalePriceList(
  container: MedusaContainer
): Promise<{ list: PriceListRow | null; warnings: string[] }> {
  const pricing: any = container.resolve(Modules.PRICING)
  const lists: PriceListRow[] = await pricing.listPriceLists(
    {},
    {
      select: [
        "id",
        "title",
        "type",
        "status",
        "rules_count",
        "starts_at",
        "ends_at",
        "created_at",
        "metadata",
      ],
      take: null,
    }
  )
  return pickSalePriceList(lists)
}

/**
 * Makes the "Rapid Fire sale" price list match `variant.metadata.sale_price`
 * through Medusa's price-list workflows. Idempotent: a run on data it already
 * matches changes nothing. `dryRun` computes the plan and the counts only.
 *
 * An existing list is never re-activated or re-ruled (staff may have drafted
 * or scheduled it on purpose; the storefront only ever shows what Medusa
 * charges, so that cannot mislead anyone). Its state is reported in `warnings`.
 */
export async function syncSalePrices(
  container: MedusaContainer,
  options: { log?: (message: string) => void; dryRun?: boolean } = {}
): Promise<SalePriceSyncResult> {
  const log = options.log ?? (() => {})
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const pricing: any = container.resolve(Modules.PRICING)

  const result: SalePriceSyncResult = {
    price_list_id: null,
    price_list_created: false,
    on_sale: 0,
    created: 0,
    updated: 0,
    removed: 0,
    unchanged: 0,
    ignored: 0,
    ignored_not_lower: 0,
    ignored_no_regular_price: 0,
    warnings: [],
  }

  const { data: variantRows } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "metadata",
      "price_set.id",
      "price_set.prices.amount",
      "price_set.prices.currency_code",
      "price_set.prices.price_list_id",
      "price_set.prices.rules_count",
      "price_set.prices.min_quantity",
      "price_set.prices.max_quantity",
    ],
    pagination: { skip: 0, take: 100000 },
  })

  const variants: SaleVariantInput[] = []
  const variantByPriceSet = new Map<string, string>()
  for (const row of variantRows as any[]) {
    if (row.price_set?.id) {
      variantByPriceSet.set(row.price_set.id, row.id)
    }
    variants.push({
      id: row.id,
      sale_price: row.metadata?.sale_price ?? null,
      regular_amount: regularAmount(row.price_set?.prices),
    })
  }

  const found = await findSalePriceList(container)
  let list = found.list
  result.warnings.push(...found.warnings)
  let existing: ExistingSalePrice[] = []
  if (list) {
    const rows: any[] = await pricing.listPrices(
      { price_list_id: [list.id] },
      {
        select: ["id", "amount", "currency_code", "price_set_id"],
        take: null,
      }
    )
    existing = rows.map((r) => ({
      id: r.id,
      variant_id: variantByPriceSet.get(r.price_set_id) ?? null,
      amount: Number(r.amount),
      currency_code: r.currency_code,
    }))
  }

  const hasOwnershipRecord = Array.isArray(list?.metadata?.[IMPORT_VARIANT_IDS_KEY])
  const previousOwned = new Set<string>(
    hasOwnershipRecord
      ? (list!.metadata![IMPORT_VARIANT_IDS_KEY] as unknown[]).filter((x): x is string => typeof x === "string")
      : []
  )
  // First run on an existing list that has no ownership record. Before the
  // first order nothing is staff-owned yet (pre-launch), so every existing row
  // counts as import-created and a sale that ended is removed. With orders we
  // cannot tell staff prices from import prices: keep them all and say so.
  let seededFromExisting = false
  if (list && !hasOwnershipRecord && existing.length) {
    if (!(await storeHasOrders(container))) {
      // A row on a variant with no metadata.sale_price cannot be shown to be
      // import-created ("no orders" is a weak proxy for "staff have not edited
      // yet"): keep it and name it, in the dry run too.
      const withSale = new Set(variants.filter((v) => v.sale_price != null).map((v) => v.id))
      const keptIds = new Set<string>()
      for (const row of existing) {
        if (!row.variant_id) continue
        if (withSale.has(row.variant_id)) previousOwned.add(row.variant_id)
        else keptIds.add(row.variant_id)
      }
      seededFromExisting = true
      if (keptIds.size) {
        result.warnings.push(
          `${keptIds.size} existing sale price(s) on variants with no sale_price in the import data were kept, not marked import-owned ` +
            `(no ownership record yet, no orders): delete them in Pricing -> price lists if the import created them. Variant ids: ${[...keptIds].join(", ")}`
        )
      }
    }
  }
  const plan = planSalePrices(variants, existing, previousOwned)
  if (plan.kept_staff) {
    result.warnings.push(
      `${plan.kept_staff} sale price(s) on variants with no sale_price in the import data were added by staff and were left alone` +
        (list && !hasOwnershipRecord && !seededFromExisting
          ? " (this price list has no ownership record and the store has orders, so import-created and staff-added prices cannot be told apart: " +
            "any sale that ended in the import data stays charged until staff delete it once in Pricing -> price lists; " +
            "the ownership record is written by this run, so later runs need no cleanup. Variant ids of the kept rows: " +
            plan.kept_staff_variant_ids.join(", ") + ")"
          : "")
    )
  }
  result.created = plan.create.length
  result.updated = plan.update.length
  result.removed = plan.remove.length
  result.unchanged = plan.unchanged
  result.on_sale = onSaleCount(plan)
  result.ignored_not_lower = plan.ignored_not_lower
  result.ignored_no_regular_price = plan.ignored_no_regular_price
  result.ignored = plan.ignored_not_lower + plan.ignored_no_regular_price

  if (list) {
    result.price_list_id = list.id
    if (list.type !== "sale") {
      result.warnings.push(
        `price list ${list.id} has type "${list.type}", expected "sale"`
      )
    }
    if (list.status !== "active") {
      result.warnings.push(
        `price list ${list.id} is ${list.status}: its prices are not charged until staff activate it`
      )
    }
    if (list.rules_count) {
      result.warnings.push(
        `price list ${list.id} has ${list.rules_count} rule(s): it applies only to matching carts`
      )
    }
    if (list.starts_at || list.ends_at) {
      result.warnings.push(
        `price list ${list.id} has a schedule (starts_at/ends_at)`
      )
    }
  }

  if (options.dryRun) {
    return result
  }

  if (!list) {
    if (!plan.create.length) {
      // Nothing is on sale: no list to create.
      return result
    }
    const { result: created } = await createPriceListsWorkflow(container).run({
      input: {
        price_lists_data: [
          {
            title: SALE_PRICE_LIST_TITLE,
            description: SALE_PRICE_LIST_DESCRIPTION,
            status: "active",
            type: "sale",
            metadata: {
              system: SALE_PRICE_LIST_MARKER,
              [IMPORT_VARIANT_IDS_KEY]: plan.managed_variant_ids,
            },
            prices: [],
          },
        ],
      } as any,
    })
    const made = (created as any[])[0]
    if (!made?.id) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "createPriceListsWorkflow returned no price list"
      )
    }
    list = made
    result.price_list_id = made.id
    result.price_list_created = true
    log(`Created price list "${SALE_PRICE_LIST_TITLE}" (${made.id})`)
  }
  const priceListId = list!.id

  // Ownership record. It is written TWICE on an existing list: first the union
  // of the old record and the ids about to be priced (so a run that dies after
  // some price writes never leaves import-created rows looking staff-owned),
  // then the final set once every price write succeeded.
  let recordedIds: string[] | null = Array.isArray(list!.metadata?.[IMPORT_VARIANT_IDS_KEY])
    ? [...(list!.metadata![IMPORT_VARIANT_IDS_KEY] as string[])].sort()
    : null
  const writeRecord = async (ids: string[]) => {
    if (result.price_list_created) return
    if (recordedIds && recordedIds.join("|") === ids.join("|")) return
    await updatePriceListsWorkflow(container).run({
      input: {
        price_lists_data: [
          {
            id: priceListId,
            metadata: { ...(list!.metadata ?? {}), [IMPORT_VARIANT_IDS_KEY]: ids },
          },
        ],
      } as any,
    })
    recordedIds = ids
  }
  await writeRecord(
    [...new Set([...previousOwned, ...(recordedIds ?? []), ...plan.managed_variant_ids])].sort()
  )

  for (const group of chunk(plan.remove, BATCH)) {
    await removePriceListPricesWorkflow(container).run({
      input: { ids: group },
    })
  }
  for (const group of chunk(plan.update, BATCH)) {
    await updatePriceListPricesWorkflow(container).run({
      input: { data: [{ id: priceListId, prices: group }] },
    })
  }
  for (const group of chunk(plan.create, BATCH)) {
    await createPriceListPricesWorkflow(container).run({
      input: { data: [{ id: priceListId, prices: group }] },
    })
  }

  // Record what the import now owns (staff-added prices are never listed).
  await writeRecord(plan.managed_variant_ids)

  log(
    `Sale prices: ${result.on_sale} variants on sale (${result.created} added, ` +
      `${result.updated} updated, ${result.removed} removed, ${result.unchanged} unchanged), ` +
      `${result.ignored} ignored (${result.ignored_not_lower} not lower than the regular price, ` +
      `${result.ignored_no_regular_price} with no regular price)`
  )
  result.warnings.forEach((w) => log(`Sale prices WARNING: ${w}`))
  return result
}
