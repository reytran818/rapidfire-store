// Plain fetch against the admin's own origin (session cookie auth), like the Affiliates, Rewards and Cash App pages.

export type PromotionCap = { code: string; max_discount_cents: number }

export type DealsFeesSettings = {
  first_order_free_shipping_enabled: boolean
  first_order_min_subtotal_cents: number
  crypto_discount_enabled: boolean
  crypto_discount_percent: number
  cashapp_fee_enabled: boolean
  cashapp_fee_percent: number
  promotion_caps_enabled: boolean
  promotion_caps: PromotionCap[]
  deal_max_saving_percent: number
}

export type DealVariation = {
  total_units: number
  denomination_per_unit: number
  unit_label: string
  denomination_label?: string | null
  fixed_price_cents?: number | null
}

export type AdminDeal = {
  id: string
  title: string
  description: string | null
  status: "draft" | "active"
  category_handles: string[]
  variations: DealVariation[]
  max_per_strain: number
  sort_order: number
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    headers: { "content-type": "application/json" },
    ...init,
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error((body as { message?: string }).message ?? `Request failed (${response.status})`)
  }
  return body as T
}

export const getSettings = () =>
  request<{ settings: DealsFeesSettings; defaults: DealsFeesSettings }>("/admin/deals-fees/settings")

export const saveSettings = (patch: Partial<DealsFeesSettings>) =>
  request<{ settings: DealsFeesSettings }>("/admin/deals-fees/settings", { method: "POST", body: JSON.stringify(patch) })

export const listDeals = () => request<{ deals: AdminDeal[]; count: number }>("/admin/deals-fees/deals")

export const updateDeal = (id: string, patch: Partial<Pick<AdminDeal, "status" | "title" | "description" | "max_per_strain">> & { variations?: DealVariation[] }) =>
  request<{ deal: AdminDeal; warnings: string[] }>(`/admin/deals-fees/deals/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify(patch) })

export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`
export const variationLabel = (v: DealVariation) => `${v.total_units} x ${v.denomination_label || v.denomination_per_unit} ${v.unit_label}`

export type ComparisonSettings = { enabled: boolean; minimum_cents: number }
const comparisonPath = "/admin/deals-fees/compare-sizes"
/** A refused read is told plainly; the rest of the page keeps working. */
export const COMPARISON_NOT_ALLOWED = "Your role cannot see the Compare sizes setting. Ask an owner or manager."
export const getComparison = async () => {
  const response = await fetch(comparisonPath, { credentials: "include" })
  if (response.status === 401 || response.status === 403) throw new Error(COMPARISON_NOT_ALLOWED)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error((body as { message?: string }).message ?? `Request failed (${response.status})`)
  return body as ComparisonSettings
}
export const saveComparison = (settings: ComparisonSettings) =>
  request<ComparisonSettings>(comparisonPath, { method: "POST", body: JSON.stringify(settings) })

export type CartTipSettings = {
  enabled: boolean
  max_price_cents: number
  excluded_product_handles: string[]
  excluded_category_handles: string[]
  /** Read only: the only categories a tip can come from. Staff can narrow it, never widen it. */
  allowed_category_handles?: string[]
}
const cartTipPath = "/admin/deals-fees/cart-tip"
export const CART_TIP_NOT_ALLOWED = "Your role cannot see the Cart tip setting. Ask an owner or manager."
export const getCartTipSettings = async () => {
  const response = await fetch(cartTipPath, { credentials: "include" })
  if (response.status === 401 || response.status === 403) throw new Error(CART_TIP_NOT_ALLOWED)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error((body as { message?: string }).message ?? `Request failed (${response.status})`)
  return body as CartTipSettings
}
export const saveCartTipSettings = (settings: CartTipSettings) =>
  request<CartTipSettings>(cartTipPath, { method: "POST", body: JSON.stringify(settings) })
/** "a, b" to ["a", "b"]: trimmed, empty and repeated entries dropped. */
export const parseHandles = (text: string) => [...new Set(text.split(/[\s,]+/).map(h => h.trim()).filter(Boolean))]
