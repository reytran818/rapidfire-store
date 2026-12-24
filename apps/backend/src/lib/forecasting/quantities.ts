import { formatStock } from "../inventory/weight"

type QuantityItem = {
  inventory_item_id: string
  unit_label: string
  /** The proven physical basis of one forecast unit, absent on older saved runs. */
  quantity_compatibility?: string
}

/** Normalize proven weights/counts; unproven pools remain item-local, including old runs. */
export function quantityBasis(item: QuantityItem): { unit: string; factor: number } {
  if (item.unit_label === "g") return { unit: "g", factor: 1 }
  const basis = item.quantity_compatibility
  const weight = basis?.match(/^legacy-weight:(\d+)$/)
  if (weight && Number(weight[1]) > 0) return { unit: "g", factor: Number(weight[1]) / 2 }
  const count = basis?.match(/^shared-count:(\d+)$/)
  if (count && Number(count[1]) > 0) return { unit: "units", factor: Number(count[1]) }
  if (basis === "count" || (!basis && item.unit_label === "units")) return { unit: "units", factor: 1 }
  return { unit: `pool units (${item.inventory_item_id})`, factor: 1 }
}

export function totalQuantities<T extends QuantityItem>(items: readonly T[], value: (item: T) => number): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const item of items) {
    const { unit, factor } = quantityBasis(item)
    const amount = value(item) * factor
    if (amount) totals[unit] = (totals[unit] ?? 0) + amount
  }
  return totals
}

/** Legacy scalar fields cannot represent mixed dimensions. Use the labeled totals. */
export function scalarQuantity(totals: Record<string, number>): number | null {
  const values = Object.values(totals)
  return values.length > 1 ? null : values[0] ?? 0
}

export function formatQuantityTotals(totals: Record<string, number>): string {
  return Object.entries(totals).sort(([a], [b]) => a.localeCompare(b)).map(([unit, amount]) =>
    unit === "g" ? formatStock(amount * 2, "half_gram") : `${amount} ${amount === 1 ? unit.replace(/^pool units(?= \()/, "pool unit").replace(/s$/, "") : unit}`
  ).join(" + ") || "0 units"
}
