// Pricing and shipping rules can name a customer: Medusa 2.21.2 accepts any attribute/value pair on a price (admin
// product and variant validators take `rules: Record<string, string>`), on a price list (`rules: Record<string,
// string[]>`, typically `customer.groups.id`) and on a shipping option (`rules: [{ attribute, operator, value }]`), and
// the pricing and fulfillment modules match them against the cart's context. So a staff member can write
// `customer_id`, `customer.email` or `customer.groups.id` conditions. Responses reach those rules as raw
// `price_rules` / `price_list_rules` rows, as the transformed `rules` record (product, variant and price list
// handlers), and as shipping-option `rules` rows (the store `list-shipping-options-for-cart` workflow adds
// `rules.attribute`, `rules.value` and `prices.price_rules.*` itself, whatever `fields` says).
//
// Callers who may not see customers (admin callers without customers.view, every /store caller) receive only the
// rule attributes below. Each is a catalogue or cart-total condition, never a person:
//  - region_id: a region id (regions are catalogue configuration, readable by every staff role and the store)
//  - item_total: a cart-total threshold (shipping tiers), a number
//  - is_return, enabled_in_store: shipping option flags, booleans
// Anything else (customer ids, emails, customer group ids, unknown future attributes) is never passed.
//
// Two treatments (audit 8, round 3):
//  1. A PRICE or PRICE LIST whose conditions include any other attribute, or whose conditions cannot all be seen
//     (`rules_count` larger than the public rules visible on it), is OMITTED from the response. Emptying its rules
//     instead would make a customer-specific price look like the ordinary currency price: the installed dashboard
//     variant screen keeps prices with `!Object.keys(p.rules || {}).length`, the pricing editor keys rule-less prices
//     by currency, and the storefront shipping tiers keep prices whose rules are all `item_total`.
//  2. Every other rule list (shipping option rules, promotion rules) loses its non-public rows but the owner object
//     stays: a shipping option is still offered and charged exactly as before, only its rule rows are shaped.
// Tax rate rules (`{ reference, reference_id }` pointing at a product, product type or shipping option) are kept.

export const PUBLIC_PRICE_RULE_ATTRIBUTES: ReadonlySet<string> = new Set(["region_id", "item_total", "is_return", "enabled_in_store"])
const TAX_RULE_REFERENCES: ReadonlySet<string> = new Set(["product", "product_type", "shipping_option"])
const RULE_ROW_KEYS = ["price_rules", "price_list_rules"] as const
// A `rules` RECORD (not array) is the transformed condition set of a price or a price list. It is judged as one only on
// an object that carries a price or price list field, so other records called `rules` are never omitted.
const PRICE_MARKERS = ["amount", "currency_code", "price_set_id", "price_list_id", "variant_id", "min_quantity", "max_quantity", "prices", "starts_at", "ends_at"]

const OMIT = Symbol("omit")

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)

const publicRuleRow = (row: unknown): boolean =>
  isRecord(row) && typeof row.attribute === "string" && PUBLIC_PRICE_RULE_ATTRIBUTES.has(row.attribute)

// A `rules` array is either price/shipping/promotion rule rows (attribute, operator, value(s)) or tax rate rules
// (reference, reference_id). Entries with none of those keys are not rules of either kind (for example the staff
// delivery cost rules list) and are left alone.
const publicRulesEntry = (row: unknown): boolean => {
  if (!isRecord(row)) return true
  if ("attribute" in row || "value" in row || "values" in row) return publicRuleRow(row)
  if ("reference" in row || "reference_id" in row) return typeof row.reference === "string" && TAX_RULE_REFERENCES.has(row.reference)
  return true
}

// The transformed rule shape maps an attribute to a string (prices) or a list of strings (price lists). A record with
// any other value (for example `{ min_reason: 8, default_rule: "..." }`) is not a pricing rule set.
const isRuleRecord = (value: Record<string, unknown>): boolean =>
  Object.values(value).every((v) => typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string")))

const looksPriced = (value: Record<string, unknown>): boolean => PRICE_MARKERS.some((key) => key in value)

/**
 * `known`: the caller established from the relation path that `value` is a price or price list.
 * True when `value` is a price or price list whose conditions a restricted caller may not see: a non-public rule row
 * or record key, or a `rules_count` larger than the public rules visible on it (conditions not returned are unknown).
 */
export function hasUndisclosableConditions(value: unknown, known = false): boolean {
  if (!isRecord(value)) return false
  let visible = 0
  for (const key of RULE_ROW_KEYS) {
    const rows = value[key]
    if (!Array.isArray(rows)) continue
    for (const row of rows) {
      if (!publicRuleRow(row)) return true
      visible += 1
    }
  }
  const rules = value.rules
  // On a known price or price list (judged by its relation path) every transformed rules record is judged, whatever
  // other fields were projected; elsewhere only on something that carries a price field.
  if (isRecord(rules) && isRuleRecord(rules) && (known || looksPriced(value))) {
    for (const attribute of Object.keys(rules)) {
      if (!PUBLIC_PRICE_RULE_ATTRIBUTES.has(attribute)) return true
      visible += 1
    }
  }
  const count = value.rules_count
  // A count above the visible public rules: some conditions were not returned, so they cannot be shown as public.
  if (typeof count === "number" && Number.isFinite(count) && count > visible) return true
  return false
}

// Round 4 (review r3 finding 2): rules are judged only on the real pricing and shipping relation paths, never by key
// name alone. An object is judged by the key that holds it (its relation name in Medusa's responses), or because it
// carries raw `price_rules` / `price_list_rules` rows (relation names only the pricing module uses):
//  - price: `prices` (product `variants[].prices`, variant `prices`, `price_set.prices`, shipping option `prices` on
//    the store list and calculate routes, price list `prices`) and `price`; raw `price_rules` rows; transformed `rules`
//    record; `rules_count`
//  - price list: `price_list`, `price_lists` (a price's price list, admin price list reads); raw `price_list_rules`
//  - shipping option: `shipping_option`, `shipping_options` (store list and calculate, admin): `rules` rows
//  - promotion: `promotion`, `promotions`: `rules` rows
//  - tax rate: `tax_rate`, `tax_rates`: `rules` rows (product, product type and shipping option references kept)
// Any other object keeps its `rules` and `rules_count` as they are; its children are still walked, so a relation path
// nested under it (a category's products, a stock location's sales channels) is shaped.
// Opaque data is never walked: `metadata`, `app_metadata`, `user_metadata` and `provider_data` at any level, and
// `data` on every installed entity whose JSON `data` column can reach a response: shipping methods, payment sessions,
// payments, shipping options, line item and shipping method tax lines (`tax_lines`), fulfillments and account holders
// (round 5, review r4 finding: a shipping option's `{ data: { prices: [...] } }` was read as a price and emptied).
// Those hold buyer, staff or provider text, never pricing module rows, and must reach the caller byte for byte. A
// `data` key under any other owner is still walked. The sweep behind this list (installed core models with a
// `data: model.json()` column) is recorded in DECISIONS.md "Opaque provider data on every data-owning entity".
type Kind = "price" | "price_list" | "shipping_option" | "promotion" | "tax_rate"
const KIND_BY_KEY: Record<string, Kind> = {
  prices: "price", price: "price",
  price_list: "price_list", price_lists: "price_list",
  shipping_option: "shipping_option", shipping_options: "shipping_option",
  promotion: "promotion", promotions: "promotion",
  tax_rate: "tax_rate", tax_rates: "tax_rate",
}
const OPAQUE_KEYS: ReadonlySet<string> = new Set(["metadata", "app_metadata", "user_metadata", "provider_data"])
const DATA_OWNERS: ReadonlySet<string> = new Set([
  "shipping_methods", "shipping_method", "payment_sessions", "payment_session", "payments", "payment",
  "shipping_options", "shipping_option", "tax_lines", "tax_line", "fulfillments", "fulfillment",
  "account_holders", "account_holder",
])

const kindByKey = (key: string): Kind | undefined =>
  Object.prototype.hasOwnProperty.call(KIND_BY_KEY, key) ? KIND_BY_KEY[key] : undefined

function kindOf(key: string | undefined, value: Record<string, unknown>): Kind | null {
  if (Array.isArray(value.price_rules)) return "price"
  if (Array.isArray(value.price_list_rules)) return "price_list"
  return key === undefined ? null : kindByKey(key) ?? null
}

function shape(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => shape(entry, key)).filter((entry) => entry !== OMIT)
  }
  if (!value || typeof value !== "object" || value instanceof Date) return value
  const toJson = (value as { toJSON?: () => unknown }).toJSON
  if (typeof toJson === "function") {
    const serialized = toJson.call(value)
    if (serialized !== value) return shape(serialized, key)
  }
  const object = value as Record<string, unknown>
  const kind = kindOf(key, object)
  if ((kind === "price" || kind === "price_list") && hasUndisclosableConditions(object, true)) return OMIT
  const out: Record<string, unknown> = {}
  for (const [child, entry] of Object.entries(object)) {
    if (OPAQUE_KEYS.has(child) || (child === "data" && key !== undefined && DATA_OWNERS.has(key))) {
      out[child] = entry
      continue
    }
    if ((RULE_ROW_KEYS as readonly string[]).includes(child) && Array.isArray(entry)) {
      out[child] = entry.filter(publicRuleRow).map((row) => shape(row, child))
      continue
    }
    if (child === "rules" && kind !== null && Array.isArray(entry)) {
      out[child] = entry.filter(publicRulesEntry).map((row) => shape(row, child)).filter((row) => row !== OMIT)
      continue
    }
    const shaped = shape(entry, child)
    // A conditioned price or price list held directly by a key (a price list detail, a price's price list) is dropped.
    if (shaped !== OMIT) out[child] = shaped
  }
  return out
}

/**
 * Returns a copy of a JSON response body with every non-public pricing or shipping rule removed and every price or
 * price list with undisclosable conditions omitted. Never mutates its input.
 */
export function withoutPersonalPriceRules(value: unknown): unknown {
  const shaped = shape(value)
  return shaped === OMIT ? {} : shaped
}
