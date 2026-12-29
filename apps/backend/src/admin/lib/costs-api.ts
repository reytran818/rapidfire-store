import { ApiError, request } from "./inventory-api"

// Admin client for the staff-only cost routes (/admin/costs/*). Types mirror the backend; the bundle does not import it.

export type ProfitGroup = {
  key: string
  title: string
  units: number
  revenue_cents: number
  known_revenue_cents: number
  cogs_cents: number
  profit_cents: number
  margin_percent: number | null
  unknown_units: number
  unknown_revenue_cents: number
}

export type ProfitResponse = {
  range: { from: string; to: string }
  profit: {
    revenue_cents: number
    orders: number
    costed: { orders: number; sales_cents: number }
    uncosted: { orders: number; sales_cents: number; imported_orders: number }
    cogs_cents: number
    delivery: { cost_cents: number; unknown_orders: number; shipping_charged_cents: number; difference_cents: number }
    gross_profit_cents: number
    gross_margin_percent: number | null
    running: { va_cents: number | null; other_cents: number | null; total_cents: number | null }
    net_profit_cents: number | null
    net_margin_percent: number | null
    incomplete: string[]
    complete: boolean
  }
  cogs_breakdown: { materials_cents: number; labour_cents: number; bulk_cents: number }
  by_product: ProfitGroup[]
  by_supplier: ProfitGroup[]
  running_lines: Array<{ id: string; kind: string; name: string; basis: string; cents: number }>
  pay_visible: boolean
}

export const getProfit = (params: { from: string; to: string; include_legacy: boolean; exclude_testers: boolean }) =>
  request<ProfitResponse>(`/admin/costs/profit?${new URLSearchParams({ from: params.from, to: params.to, include_legacy: String(params.include_legacy), exclude_testers: String(params.exclude_testers) })}`)

export type Material = { id: string; name: string; unit_micro: number | null; active: boolean }
export type BulkItem = { inventory_item_id: string; sku: string | null; title: string | null; unit_cost_micro: number | null }

export type SizeCost = {
  variant_id: string
  product_id: string
  product_title: string
  product_handle: string
  product_status: string | null
  variant_title: string | null
  sku: string | null
  mode: "prepackaged" | "in_house"
  price_cents: number | null
  unit_cost_micro: number | null
  unit_cost_cents: number | null
  parts_cents: { bulk: number; materials: number; labour: number } | null
  profit_cents: number | null
  margin_percent: number | null
  cost_incomplete: boolean
  incomplete: string[]
  supplier: string | null
  items: Array<{ inventory_item_id: string; sku: string | null; required_quantity: number; unit_cost_micro: number | null; stock_unit: string | null }>
  profile: { bulk_inventory_item_id: string | null; bulk_half_grams_per_unit: number | null; labour_micro: number | null; materials: Array<{ material_id: string; quantity: number }> }
}

export type ProductCostsResponse = {
  sizes: SizeCost[]
  materials: Material[]
  bulk_items: BulkItem[]
  receipts?: Array<{ inventory_item_id: string; receipts: Array<{ id: string; kind: string; costed: boolean; units: number; total_micro: number; supplier: string | null; created_at: string }> }>
  counts?: { sizes: number; incomplete: number; in_house: number }
}

export const getAllSizeCosts = () => request<ProductCostsResponse>("/admin/costs/products")
export const getProductCosts = (productId: string) => request<ProductCostsResponse>(`/admin/costs/products/${productId}`)

const json = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) })

export const saveSizeProfile = (variantId: string, body: { mode: "prepackaged" | "in_house"; bulk_inventory_item_id?: string | null; bulk_grams_per_unit?: number | null; labour?: string | null; materials: Array<{ material_id: string; quantity: number }> }) =>
  request<{ sizes: SizeCost[] }>(`/admin/costs/sizes/${variantId}`, json("PUT", body))

export const addMaterial = (body: { name: string; cost: string | null }) => request<{ materials: Material[] }>("/admin/costs/materials", json("POST", body))
export const patchMaterial = (id: string, body: { name?: string; cost?: string | null; active?: boolean }) => request<{ materials: Material[] }>(`/admin/costs/materials/${id}`, json("PATCH", body))
export const removeMaterial = (id: string) => request<{ materials: Material[] }>(`/admin/costs/materials/${id}`, json("DELETE"))

export type OperatingEntry = { id: string; kind: "va" | "other"; name: string; basis: string; amount: number; hours_per_week: number | null; start_date: string; end_date: string | null; about_per_month_cents: number | null }
export type OperatingResponse = { pay_visible: boolean; total_30_days_cents: number | null; entries: OperatingEntry[] }
export const getOperating = () => request<OperatingResponse>("/admin/costs/operating")
export type OperatingBody = { kind: "va" | "other"; name: string; basis: string; amount: string; hours_per_week?: number | null; start_date: string; end_date?: string | null; note?: string | null }
export const addOperating = (body: OperatingBody) => request<{ id: string }>("/admin/costs/operating", json("POST", body))
export const removeOperating = (id: string) => request<{ id: string }>(`/admin/costs/operating/${id}`, json("DELETE"))

export type DeliveryRulesResponse = { rules: Array<{ id: string; area: string | null; option_id: string | null; cost_cents: number }>; options: Array<{ id: string; name: string }>; areas: string[] }
export const getDeliveryRules = () => request<DeliveryRulesResponse>("/admin/costs/delivery-rules")
export const addDeliveryRule = (body: { area?: string | null; option_id?: string | null; cost: string }) => request<DeliveryRulesResponse>("/admin/costs/delivery-rules", json("POST", body))
export const removeDeliveryRule = (id: string) => request<{ id: string }>(`/admin/costs/delivery-rules/${id}`, json("DELETE"))

export type OrderCosts = {
  order_id: string
  snapshotted: boolean
  cost_known: boolean
  cogs_cents: number
  unknown_lines: number
  lines: Array<{ line_item_id: string; title: string; quantity: number; returned: number; cost_cents: number | null; supplier: string | null; reason: string | null; revenue_cents: number }>
  shipping_charged_cents: number
  delivery: { override_cents: number | null; cost_cents: number | null; source: string; area: string | null; snapshot_at: string | null } | null
}
export const getOrderCosts = (orderId: string) => request<OrderCosts>(`/admin/costs/orders/${orderId}`)
export const setDeliveryOverride = (orderId: string, cost: string | null) => request<{ order_id: string }>(`/admin/costs/orders/${orderId}/delivery`, json("PUT", { cost }))

export type MakeUnitsBody = { request_id: string; pool_inventory_item_id: string; bulk_inventory_item_id: string; quantity: number; bulk_grams_per_unit: number; materials: Array<{ material_id: string; quantity: number }>; labour?: string | null; note?: string | null }
export const makeUnits = (body: MakeUnitsBody) => request<{ production_id: string; import_id: string; quantity: number; total_cents: number; per_unit_cents: number; repeated?: boolean }>("/admin/costs/make-units", json("POST", body))
export const getRuns = () => request<{ runs: Array<{ id: string; quantity: number; bulk_half_grams: number; total_cents: number; status: string; created_at: string; bulk_sku: string | null; pool_sku: string | null }> }>("/admin/costs/make-units")
export const undoRun = (id: string) => request<{ undone: boolean; conflicts: string[] }>(`/admin/costs/make-units/${id}/undo`, json("POST", {}))

export { ApiError }

/** Hundredths-of-a-cent precision for unit costs: micro-cents to dollars with up to 4 decimals. */
export const unitDollars = (micro: number | null) =>
  micro === null ? "unknown" : `$${(micro / 100_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
