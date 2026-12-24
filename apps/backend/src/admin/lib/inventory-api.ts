// Admin-side client for the inventory and reporting routes (plain fetch, session
// cookie auth). Types mirror the backend (the admin bundle does not import backend code).

export type StockRow = {
  stock_unit?: "half_gram" | null
  inventory_item_id: string
  sku: string | null
  label: string
  product_id: string | null
  product_handle: string | null
  stocked: number
  reserved: number
  available: number
  threshold: number
  product_threshold?: number | null
  threshold_source: "variant" | "product" | "default"
  state: "out" | "low" | "ok" | "no_stock_level"
  is_pool: boolean
  unit: string
}

/** A row from the product stock route: the counted states plus the ones with no count to show. */
export type ProductStockItem = Omit<StockRow, "state"> & { state: StockRow["state"] | "not_managed" | "not_listed" }

export type Movement = {
  unit?: "g" | "unit"
  metadata?: Record<string, unknown> | null
  id: string
  created_at: string
  inventory_item_id: string
  location_id: string
  sku: string | null
  item_title: string | null
  reason: string
  reason_label: string
  source: string
  stocked_before: number
  stocked_after: number
  reserved_before: number
  reserved_after: number
  delta_stocked: number
  delta_reserved: number
  actor_id: string | null
  actor: string | null
  order_id: string | null
  order_display_id: string | null
  import_id: string | null
  note: string | null
  products: { id: string; title: string; handle: string }[]
}

export type RestockRow = {
  stock_unit?: "half_gram" | null
  /** Staff-only receiving cost (micro-cents, see src/lib/costing); absent = cost unknown. */
  cost?: { total_micro: number; cost_unit: string; entered: string; supplier: string | null } | null
  row: number
  input: { sku: string | null; handle: string | null; size: string | null; quantity: number | null; unit?: string | null; removal_reason?: string | null; note?: string | null; mode: "set" | "add" | "remove" }
  status: "ok" | "unchanged" | "error"
  errors: string[]
  warnings: string[]
  inventory_item_id: string | null
  sku: string | null
  label: string | null
  via: string | null
  factor: number
  delta: number | null
  before: number | null
  after: number | null
  reserved: number | null
}

export type RestockPreview = {
  import_id: string
  file_name: string
  mode: "set" | "add" | "remove"
  counts: { rows: number; ok: number; unchanged: number; errors: number; items: number; units_added: number; units_removed: number }
  rows: RestockRow[]
  items: { inventory_item_id: string; sku: string | null; label: string | null; rows: number[]; before: number; after: number; delta: number }[]
  already_applied: { import_id: string; applied_at: string } | null
}

export type StockImport = {
  id: string
  file_name: string
  file_type: string
  mode: string
  status: "previewed" | "applied" | "rolled_back" | "failed"
  summary: { rows?: number; ok?: number; errors?: number; items?: number; units_added?: number; units_removed?: number } | null
  created_at: string
  applied_at: string | null
  rolled_back_at: string | null
  rollback: { restored: number; conflicts: number } | null
}

export type Bucket = { orders: number; cents: number }
export type Basis = "placed" | "cash"
export type MoneySplit = {
  items_cents: number
  shipping_cents: number
  tax_cents: number
  store_credit_cents: number
  pm_discount_cents: number
  pm_fee_cents: number
}
export type Summary = {
  range: { from: string; to: string; days: number }
  options: { include_legacy: boolean; exclude_testers: boolean; basis?: Basis }
  counted: { orders: number; gross_cents: number; refunded_cents: number; revenue_cents: number; aov_cents: number; split?: MoneySplit; promotion_discount_cents?: number; payment_discount_cents?: number; discount_cents?: number }
  by_origin: { native: Bucket; imported: Bucket }
  unpaid: { orders: number; cents: number; cash_app_orders: number; cash_app_cents: number }
  canceled: { after_payment: Bucket & { refunded?: Bucket; partly_refunded?: Bucket & { refunded_cents: number; not_refunded_cents: number }; not_refunded?: Bucket; not_refunded_cents?: number }; before_payment: Bucket }
  refunds: { orders: number; cents: number; unknown_orders?: number; unknown_cents?: number }
  methods: { method: string; label: string; orders: number; revenue_cents: number; share: number }[]
  customers: { new_orders: number; repeat_orders: number; unknown_orders: number }
  days: ({ day: string; orders: number; revenue_cents: number } & Partial<MoneySplit> & { gross_cents?: number; refunded_cents?: number })[]
  excluded: { testers: number; imported: number }
}
export type TopRow = { key: string; title: string; units: number; revenue_cents: number }

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = "ApiError"
    this.status = status
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
  })
  const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null
  if (!response.ok) throw new ApiError(body?.message ?? `Request failed (${response.status})`, response.status)
  return body as T
}

export const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const search = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") search.set(k, String(v))
  }
  const text = search.toString()
  return text ? `?${text}` : ""
}

/** Saves a file download from an admin route (CSV). */
export async function download(path: string, fallbackName: string) {
  const response = await fetch(path, { credentials: "include", headers: { Accept: "text/csv" } })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw new ApiError(body?.message ?? `Download failed (${response.status})`, response.status)
  }
  const blob = await response.blob()
  const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? fallbackName
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

// ---- stock ---------------------------------------------------------------

export const listMovements = (params: Record<string, string | number | boolean | undefined>) =>
  request<{ movements: Movement[]; count: number; offset: number; limit: number }>(`/admin/inventory-ops/movements${qs(params)}`)

export const listLowStock = (params: Record<string, string | number | undefined>) =>
  request<{
    counts: { out: number; low: number; ok: number; no_stock_level: number }
    default_threshold: number
    count: number
    items: StockRow[]
  }>(`/admin/inventory-ops/low-stock${qs(params)}`)

export type HealthFlag =
  | "no_thumbnail"
  | "image_missing_alt"
  | "no_sizes"
  | "size_missing_price"
  | "size_no_stock"
  | "size_no_stock_level"
  | "size_pool_short"
  | "no_brand"
  | "no_category"
  | "lab_not_certificate_backed"
  | "effects_ai_suggested"
  | "not_in_sales_channel"
  | "no_description"

export type HealthStatus = "published" | "draft" | "proposed" | "rejected"

export type CatalogHealth = {
  offset: number
  counts: { published: number; draft: number; proposed: number; rejected: number; other: number; total: number }
  status: HealthStatus
  checked: number
  with_issues: number
  published_checked: number
  published_with_issues: number | null
  summary: Record<HealthFlag, number>
  count: number
  items: Array<{ product_id: string; handle: string; title: string; flags: HealthFlag[]; sizes: Array<{ title: string; flags: string[] }> }>
}

export const catalogHealth = (params: Record<string, string | number | undefined>) =>
  request<CatalogHealth>(`/admin/catalog-health${qs(params)}`)

export type HealthHistoryRow = {
  week_key: string
  taken_at: string
  published_checked: number
  published_with_issues: number
  draft_checked: number
  draft_with_issues: number
  summary: Record<HealthFlag, number>
  change: { published_with_issues: number; summary: Record<HealthFlag, number> } | null
}

export const catalogHealthHistory = (weeks = 12) =>
  request<{ weeks: number; count: number; snapshots: HealthHistoryRow[] }>(`/admin/catalog-health/history${qs({ weeks })}`)

export const productStock = (productId: string) =>
  request<{ default_threshold: number; items: ProductStockItem[] }>(`/admin/inventory-ops/products/${encodeURIComponent(productId)}/stock`)

export const setThreshold = (target: { product_id?: string; variant_id?: string }, threshold: number | null) =>
  request<{ ok: true }>("/admin/inventory-ops/thresholds", { method: "POST", body: JSON.stringify({ ...target, threshold }) })

export const saveDefaultThreshold = (value: number) =>
  request<unknown>("/admin/forecasting/settings", { method: "POST", body: JSON.stringify({ default_low_stock_threshold: value }) })

export const digestInfo = () =>
  request<{ enabled: boolean; recipients: number; out: number; low: number; no_stock_level: number; newly_out: number }>("/admin/inventory-ops/low-stock/digest")

export const sendDigest = () => request<{ status: string; sent: number; skipped: number; failed: number }>("/admin/inventory-ops/low-stock/digest", { method: "POST", body: "{}" })

// ---- restock -------------------------------------------------------------

const MAX_FILE_BYTES = 5 * 1024 * 1024

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return btoa(binary)
}

export async function encodeFile(file: File) {
  if (file.size > MAX_FILE_BYTES) throw new ApiError("That file is larger than 5 MB. Split it into smaller files.", 0)
  return { content: toBase64(new Uint8Array(await file.arrayBuffer())), encoding: "base64" as const }
}

export const previewRestock = async (file: File, mode: "set" | "add" | "remove") =>
  request<RestockPreview>("/admin/inventory-ops/restock/preview", {
    method: "POST",
    body: JSON.stringify({ file_name: file.name, mode, ...(await encodeFile(file)) }),
  })

export const applyRestock = (importId: string, rows: number[]) =>
  request<{
    import_id: string
    applied: number
    units_added: number
    units_removed: number
    skipped: { row: number; reason: string }[]
    warnings: { row: number; sku: string | null; message: string }[]
    ledger_rows: number
  }>("/admin/inventory-ops/restock/apply", { method: "POST", body: JSON.stringify({ import_id: importId, rows }) })

export const rollbackRestock = (importId: string) =>
  request<{ import_id: string; restored: number; conflicts: { sku: string | null; label: string | null; reason: string }[] }>(
    `/admin/inventory-ops/restock/${encodeURIComponent(importId)}/rollback`,
    { method: "POST", body: "{}" }
  )

export const listImports = (offset = 0) =>
  request<{ imports: StockImport[]; count: number }>(`/admin/inventory-ops/restock${qs({ offset, limit: 20 })}`)

// ---- reports -------------------------------------------------------------

export type Dashboard = {
  as_of: string
  windows: { today: Summary; last_7_days: Summary; last_30_days: Summary }
  top_products: TopRow[]
  top_variants: TopRow[]
  low_stock: { out: number; low: number; ok: number; no_stock_level: number; default_threshold: number }
  imported_orders_in_history: number
}

export const getDashboard = (params: { include_legacy: boolean; exclude_testers: boolean }) =>
  request<Dashboard>(`/admin/reports/dashboard${qs(params)}`)

export const getSales = (params: Record<string, string | boolean | undefined>) =>
  request<{ summary: Summary; top_products: TopRow[]; top_variants: TopRow[]; removals: Array<{ inventory_item_id: string; title: string | null; removal_reason: string | null; unit: string; display_quantity: number }>; generated_at?: string }>(`/admin/reports/sales${qs(params)}`)

// ---- packing -------------------------------------------------------------

export type PackableOrder = { id: string; number: string; placed_at: string; paid_at?: string | null; units_to_pack: number; paid: boolean; method: string }
export type PickList = {
  generated_at: string
  total_units: number
  categories: {
    category: string
    units: number
    brands: { brand: string; units: number; items: { key: string; title: string; variant: string | null; sku: string | null; quantity: number; orders: { order_number: string; quantity: number }[] }[] }[]
  }[]
  unpaid_count?: number
  dropped?: { order_id: string; reason: string }[]
  orders: { order_id: string; order_number: string; paid?: boolean; provider_id?: string | null; delivery_window?: string | null; units: number; lines: { title: string; variant: string | null; sku: string | null; quantity: number }[] }[]
}

export const listPackable = (offset: number, limit: number, paidOnly = false) =>
  request<{ orders: PackableOrder[]; count: number; limit: number; offset: number }>(`/admin/packing-list/orders${qs({ offset, limit, ...(paidOnly ? { paid_only: "true" } : {}) })}`)
export const buildPickList = (orderIds: string[]) =>
  request<PickList>(`/admin/packing-list${qs({ order_ids: orderIds.join(",") })}`)

// ---- formatting ----------------------------------------------------------

export const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })

export const dateTime = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })

export const signed = (n: number) => (n > 0 ? `+${n}` : String(n))

// ---- flywheel (weekly input metrics) --------------------------------------------------------------------

export type FlywheelPoint = { week: string; value: number | null; secondary: number | null; numerator: number | null; denominator: number | null; reason?: "not_kept" | "no_sends" }
export type FlywheelMetric = {
  id: string
  label: string
  definition: string
  unit: "percent" | "cents" | "hours" | "count"
  status: "ok" | "no_data" | "tracking_off" | "windows_off" | "not_recorded"
  note: string | null
  points: FlywheelPoint[]
}
export type Flywheel = { as_of: string; lag_note: string; restated_note: string; timezone: string; weeks: Array<{ key: string; from: string; to: string; current: boolean }>; metrics: FlywheelMetric[] }

export const getFlywheel = (weeks = 8) => request<Flywheel>(`/admin/reports/flywheel${qs({ weeks })}`)
