// Restock by file: rows from a CSV/XLSX, matched to inventory items, planned
// as set, add or reasoned removal quantities at one stock location.

export type RestockMode = "set" | "add" | "remove"

export const MAX_RESTOCK_ROWS = 5000
/** A single row may not move stock by more than this (typo guard). */
export const MAX_ROW_QUANTITY = 100_000

/** One parsed spreadsheet row, before matching. */
export type RestockRow = {
  /** Row number as the spreadsheet shows it (header is row 1). */
  row: number
  sku: string | null
  handle: string | null
  size: string | null
  quantity: number | null
  quantity_text?: string
  unit?: string | null
  removal_reason?: string | null
  note?: string | null
  /** Optional cost entered at receiving (dollars, per cost_unit) and the supplier (farm). Staff only. */
  cost?: string | null
  cost_unit?: string | null
  supplier?: string | null
  /** SERVER ONLY, never read from a file: true for rows the Make units service builds (the only rows that may use the converted_to_product reason). */
  server_built?: boolean
  /** SERVER ONLY, never read from a file: the exact total cost of units made in house (Make units). */
  cost_total_micro?: number | null
  /** The row's own mode; falls back to the file default. */
  mode: RestockMode | null
  /** Problems found while parsing (not matching). */
  errors: string[]
}

/** One inventory item the catalog index knows, at the warehouse. */
export type IndexVariant = {
  variant_id: string
  variant_sku: string | null
  variant_title: string | null
  /** metadata.denomination, e.g. "0.125" */
  denomination: string | null
  required_quantity: number
  product_id: string
  product_handle: string
  product_title: string
  product_status?: string | null
  /** metadata.low_stock_threshold on the product / the variant, as stored (any type). */
  product_threshold?: unknown
  variant_threshold?: unknown
  manage_inventory?: boolean
}

export type IndexItem = {
  stock_unit?: "half_gram" | null
  inventory_item_id: string
  sku: string | null
  title: string | null
  /** null = no stock level at the location. */
  stocked: number | null
  reserved: number | null
  variants: IndexVariant[]
}

export type CatalogIndex = {
  items: IndexItem[]
}

/** The cost of one receiving row, worked out exactly (micro-cents; see src/lib/costing). */
export type RowCost = {
  total_micro: number
  cost_unit: string
  /** The entered price as typed, for the preview. */
  entered: string
  supplier: string | null
}

export type MatchVia = "item_sku" | "variant_sku" | "handle_size" | "handle"

export type MatchedRow = {
  stock_unit?: "half_gram" | null
  row: number
  input: { sku: string | null; handle: string | null; size: string | null; quantity: number | null; mode: RestockMode; unit?: string | null; removal_reason?: string | null; note?: string | null; cost?: string | null; cost_unit?: string | null; supplier?: string | null }
  /** Set when the row carries a valid cost. Absent = "cost unknown". */
  cost?: RowCost | null
  status: "ok" | "unchanged" | "error"
  /** Blocking problems (the row cannot be applied). */
  errors: string[]
  /** Things to look at that do not block. */
  warnings: string[]
  inventory_item_id: string | null
  sku: string | null
  label: string | null
  via: MatchVia | null
  /** Inventory units per unit of the row's quantity (a 1/4 oz row of an eighth-based pool is 2). */
  factor: number
  /** Change to the item's stocked quantity this row asks for, in inventory units (set rows: resolved against `before`). */
  delta: number | null
  before: number | null
  after: number | null
  reserved: number | null
}

/** What a receiving item brings in cost terms: costed rows add to the average, the rest are "cost unknown". */
export type ItemCost = {
  total_micro: number
  costed_units: number
  uncosted_units: number
  supplier: string | null
}

export type PlannedItem = {
  cost?: ItemCost | null
  stock_unit?: "half_gram" | null
  removal_reason?: string | null
  note?: string | null
  inventory_item_id: string
  sku: string | null
  label: string | null
  rows: number[]
  before: number
  after: number
  delta: number
  reserved: number
}

export type RestockPlan = {
  rows: MatchedRow[]
  items: PlannedItem[]
  counts: { rows: number; ok: number; unchanged: number; errors: number; items: number; units_added: number; units_removed: number }
}
