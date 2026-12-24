// Restricted catalogue readers can select only these scalar columns and reviewed relations.
// Never infer permission from a relation's name: reverse links can lead back to orders or customers.
import { MedusaError } from "@medusajs/framework/utils"

type Entity = { fields: string[]; relations: Record<string, string>; requestedFields: string[] }
const common = "created_at updated_at deleted_at"
const entity = (fields: string, relations: Record<string, string> = {}, requestedFields = ""): Entity => ({
  fields: [...new Set(`${common} ${fields}`.split(" ").filter(Boolean))], relations,
  // Handler-only computed fields are permitted when explicitly requested, never added by '*'.
  requestedFields: requestedFields.split(" ").filter(Boolean),
})
const entities: Record<string, Entity> = {
  product: entity("id title handle subtitle description is_giftcard status thumbnail weight length height width origin_country hs_code mid_code material discountable external_id metadata type_id collection_id", {
    type: "type", collection: "collection", options: "option", tags: "type", images: "image", variants: "variant", sales_channels: "channel", categories: "category", shipping_profile: "shipping_profile", strain_profile: "strain",
  }),
  variant: entity("id title sku barcode ean upc allow_backorder manage_inventory hs_code origin_country mid_code material weight length height width metadata variant_rank thumbnail product_id", {
    product: "product", options: "option_value", images: "image", prices: "price", price_set: "price_set", inventory_items: "inventory_link",
  }, "inventory_quantity"),
  option: entity("id title is_exclusive metadata", { values: "option_value", products: "product" }),
  option_value: entity("id value rank metadata option_id", { option: "option" }),
  type: entity("id value external_id metadata"),
  collection: entity("id title handle external_id metadata", { products: "product" }),
  image: entity("id url metadata rank product_id", { variants: "variant" }),
  category: entity("id name description handle mpath is_active is_internal rank external_id metadata parent_category_id", { parent_category: "category", category_children: "category", products: "product" }),
  channel: entity("id name description is_disabled metadata", { products: "product", stock_locations: "location" }),
  region: entity("id name currency_code automatic_taxes metadata", { countries: "country", payment_providers: "provider" }),
  country: entity("iso_2 iso_3 num_code name display_name region_id metadata"),
  provider: entity("id is_enabled"),
  location: entity("id name metadata address_id", { address: "address", sales_channels: "channel", fulfillment_sets: "fulfillment_set" }),
  address: entity("id address_1 address_2 company city country_code phone province postal_code metadata"),
  fulfillment_set: entity("id name type metadata", { service_zones: "service_zone" }),
  service_zone: entity("id name fulfillment_set_id metadata"),
  shipping_profile: entity("id name type metadata"),
  inventory: entity("id sku origin_country hs_code mid_code material unit_of_measure weight length height width reserved_quantity stocked_quantity requires_shipping description title thumbnail metadata reserved_quantity raw_reserved_quantity stocked_quantity raw_stocked_quantity", { location_levels: "level", reservation_items: "reservation", variants: "variant" }),
  inventory_link: entity("id variant_id inventory_item_id required_quantity", { inventory: "inventory", variant: "variant" }),
  level: entity("available_quantity id location_id stocked_quantity raw_stocked_quantity reserved_quantity raw_reserved_quantity incoming_quantity raw_incoming_quantity metadata inventory_item_id available_quantity raw_available_quantity", { stock_locations: "location", inventory_item: "inventory" }),
  reservation: entity("id line_item_id allow_backorder location_id quantity raw_quantity raw_quantity external_id description created_by metadata inventory_item_id", { inventory_item: "inventory", location: "location" }),
  price_list: entity("id title description status type starts_at ends_at rules_count metadata", { prices: "price", price_list_rules: "price_list_rule" }),
  price: entity("id title currency_code amount raw_amount min_quantity raw_min_quantity max_quantity raw_max_quantity rules_count price_set_id price_list_id", { price_rules: "price_rule", price_set: "price_set" }),
  price_rule: entity("id attribute value operator priority price_id"),
  price_list_rule: entity("id attribute value price_list_id"),
  price_set: entity("id", { prices: "price", variant: "variant" }),
  user: entity("id email first_name last_name avatar_url metadata"),
  // The store record (owner question 75). metadata is selectable because Medusa's defaults request it; the gate strips
  // it from the response for callers without admin.read. No relation leads past currencies and locales.
  store: entity("id name default_sales_channel_id default_region_id default_location_id metadata", { supported_currencies: "store_currency", supported_locales: "store_locale" }),
  store_currency: entity("id currency_code is_default store_id", { currency: "currency" }),
  currency: entity("code symbol symbol_native name decimal_digits rounding raw_rounding"),
  store_locale: entity("id locale_code store_id", { locale: "locale" }),
  locale: entity("code name"),
  strain: entity("id strain_type lineage tier base subcategory thc_percentage cbd_percentage potency_level potency_profile consumption effects effects_source effects_suggested_at effects_model terpenes flavor_notes brands brand_collaborators rating nose_rating limited featured on_sale eligible_for_rewards eligible_for_deals is_vip_exclusive batch_id legacy_id potency_unit thc_mg_per_unit cbd_mg_per_unit thc_mg_total cbd_mg_total total_cannabinoids_percentage lab_name lab_tested_at lab_batch_id coa_url data_source updated_by lab_updated_at lab_certified"),
}
const roots: Record<string, string> = {
  products: "product", "product-variants": "variant", "product-options": "option", "product-categories": "category",
  collections: "collection", "product-tags": "type", "product-types": "type", "sales-channels": "channel",
  "shipping-profiles": "shipping_profile", "stock-locations": "location", "inventory-items": "inventory",
  "price-lists": "price_list", regions: "region", users: "user", reservations: "reservation", stores: "store",
}

function expandField(root: string, raw: string): string[] | null {
  // Keep Medusa's additive and subtractive modifiers, including '+' decoded as a space.
  const modifier = /^[+ -]/.test(raw) ? raw[0] : ""
  const field = modifier ? raw.slice(1) : raw
  // Installed reservation defaults also use nested relation syntax: inventory_item.*location_levels.
  const wildcard = field.split(".").some((part) => part.startsWith("*"))
  const path = field === "*" ? "" : field.replace(/\.\*$/, "").replace(/(^|\.)\*/g, "$1")
  // The installed dashboard still requests this obsolete relation; the product service discards it.
  if (root === "product" && path === "product_options") return []
  const parts = path ? path.split(".") : []
  let node = entities[root]
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const relation = Object.prototype.hasOwnProperty.call(node.relations, part) ? node.relations[part] : undefined
    if (relation) {
      node = entities[relation]
    } else if (i === parts.length - 1 && !wildcard && (node.fields.includes(part) || node.requestedFields.includes(part))) {
      return [raw]
    } else {
      return null
    }
  }
  // In a replacement projection Medusa strips '-' and selects that field. Validate
  // exclusions too, even when they would only remove defaults in an additive query.
  if (modifier === "-") return [raw]
  // Expand relation wildcards to explicit scalar columns, so future module links/columns stay closed.
  return node.fields.filter(Boolean).map((field) => `${modifier}${path ? `${path}.` : ""}${field}`)
}

/** Applies before the handler, whether Medusa's query transformer ran before or after this middleware. */
export function restrictReadProjection(req: {
  method?: string
  query?: Record<string, unknown>
  queryConfig?: { fields?: string[] }
  originalUrl?: string
  url?: string
}, path: string): boolean {
  const segments = path.split("/").filter(Boolean).map((part) => {
    try { return decodeURIComponent(part).toLowerCase() } catch { return part }
  })
  const family = segments[1]
  let root = Object.prototype.hasOwnProperty.call(roots, family) ? roots[family] : undefined
  if (family === "product-options" && segments[3] === "values") root = "option_value"
  if (family === "products" && segments[3] === "variants") root = "variant"
  if (family === "products" && segments[3] === "options") root = "option"
  if (family === "inventory-items" && segments[3] === "location-levels") root = "level"
  if (family === "price-lists" && segments[3] === "prices") root = "price"
  // Nested writes can return their parent rather than the entity named in the URL.
  const method = req.method?.toUpperCase() ?? "GET"
  if (method !== "GET" && method !== "HEAD") {
    if (family === "products") {
      const variantParent = segments[3] === "variants" &&
        (segments.length === 4 || (segments.length === 5 && segments[4] !== "batch"))
      if (variantParent || segments[3] === "options") root = "product"
    }
    if (family === "inventory-items" && segments[3] === "location-levels" && segments[4] !== "batch") root = "inventory"
  }
  if (!root) return true // Custom routes construct their own response and do not forward core projections.
  const expand = (fields: string[]) => {
    const result = fields.filter(Boolean).map((field) => expandField(root, field))
    return result.some((field) => field === null) ? null : result.flat() as string[]
  }
  // Check both the transport and the transformed config, including repeated/array fields.
  const query = new URLSearchParams((req.originalUrl ?? req.url ?? "").split("?")[1] ?? "")
  const supplied = query.getAll("fields")
  if (supplied.length > 1 || supplied.some((fields) => !expand(fields.split(",")))) return false
  const raw = req.query?.fields
  if (raw !== undefined) {
    if (typeof raw !== "string") return false
    const fields = expand(raw.split(","))
    if (!fields) return false
    const additive = raw.split(",").filter(Boolean).every((field) => /^[+ *-]/.test(field) || field.endsWith(".*"))
    req.query!.fields = fields.map((field) => additive && !/^[+ -]/.test(field) ? `+${field}` : field).join(",")
  }
  const checkConfig = (value: typeof req.queryConfig): boolean => {
    if (value?.fields) {
      const fields = expand(value.fields)
      if (!fields) return false
      value.fields = fields
    }
    return true
  }
  let config = req.queryConfig
  if (!checkConfig(config)) return false
  // The wildcard staff middleware precedes core query transformation. Guard its
  // later assignment too, including omitted fields and additive default relations.
  // The transformer aliases remoteQueryConfig to this checked object afterwards.
  Object.defineProperty(req, "queryConfig", {
    configurable: true,
    enumerable: true,
    get: () => config,
    set: (value: typeof req.queryConfig) => {
      if (!checkConfig(value)) {
        throw new MedusaError(MedusaError.Types.FORBIDDEN, "Not allowed: this field projection is restricted for your account.")
      }
      config = value
    },
  })
  return true
}
