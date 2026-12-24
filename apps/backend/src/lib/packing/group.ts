// Groups the lines of selected orders into a pick list (by category, then brand)
// and keeps the per-order breakdown for packing. Pure.

export type PackLine = {
  order_id: string
  order_number: string
  product_id: string | null
  variant_id: string | null
  product_title: string
  variant_title: string | null
  sku: string | null
  category: string | null
  brand: string | null
  quantity: number
}

export type PickItem = {
  key: string
  title: string
  variant: string | null
  sku: string | null
  quantity: number
  orders: Array<{ order_number: string; quantity: number }>
}

export type PickBrand = { brand: string; units: number; items: PickItem[] }
export type PickCategory = { category: string; units: number; brands: PickBrand[] }

export type PackOrder = { order_id: string; order_number: string; units: number; lines: Array<{ title: string; variant: string | null; sku: string | null; quantity: number }> }

export const NO_CATEGORY = "Other"
export const NO_BRAND = "No brand"

const byName = (last: string) => (a: string, b: string) => (a === last ? 1 : b === last ? -1 : a.localeCompare(b))

export function groupPickList(lines: readonly PackLine[]): { categories: PickCategory[]; orders: PackOrder[]; total_units: number } {
  const tree = new Map<string, Map<string, Map<string, PickItem>>>()
  const orders = new Map<string, PackOrder>()
  let total = 0
  for (const l of lines) {
    if (!(l.quantity > 0)) continue
    total += l.quantity
    const category = l.category?.trim() || NO_CATEGORY
    const brand = l.brand?.trim() || NO_BRAND
    const brands = tree.get(category) ?? new Map()
    const items = brands.get(brand) ?? new Map<string, PickItem>()
    const key = l.variant_id ?? `${l.product_id ?? l.product_title}:${l.variant_title ?? ""}`
    const item = items.get(key) ?? { key, title: l.product_title, variant: l.variant_title, sku: l.sku, quantity: 0, orders: [] }
    item.quantity += l.quantity
    const existing = item.orders.find((o) => o.order_number === l.order_number)
    if (existing) existing.quantity += l.quantity
    else item.orders.push({ order_number: l.order_number, quantity: l.quantity })
    items.set(key, item)
    brands.set(brand, items)
    tree.set(category, brands)

    const order = orders.get(l.order_id) ?? { order_id: l.order_id, order_number: l.order_number, units: 0, lines: [] }
    order.units += l.quantity
    order.lines.push({ title: l.product_title, variant: l.variant_title, sku: l.sku, quantity: l.quantity })
    orders.set(l.order_id, order)
  }
  const categories: PickCategory[] = [...tree.keys()].sort(byName(NO_CATEGORY)).map((category) => {
    const brandMap = tree.get(category) as Map<string, Map<string, PickItem>>
    const brands: PickBrand[] = [...brandMap.keys()].sort(byName(NO_BRAND)).map((brand) => {
      const items = [...(brandMap.get(brand) as Map<string, PickItem>).values()].sort(
        (a, b) => a.title.localeCompare(b.title) || (a.variant ?? "").localeCompare(b.variant ?? "")
      )
      return { brand, units: items.reduce((s, i) => s + i.quantity, 0), items }
    })
    return { category, units: brands.reduce((s, b) => s + b.units, 0), brands }
  })
  return {
    categories,
    orders: [...orders.values()].sort((a, b) => a.order_number.localeCompare(b.order_number, undefined, { numeric: true })),
    total_units: total,
  }
}
