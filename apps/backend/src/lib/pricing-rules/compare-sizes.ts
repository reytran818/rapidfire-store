import { z } from "@medusajs/framework/zod"
import { formatSize } from "./cart-tip-label"

export const comparisonSettings = z.object({
  enabled: z.boolean(),
  minimum_cents: z.number().int().min(1).max(100000),
}).strict()

export type ComparisonSettings = z.infer<typeof comparisonSettings>

export type ComparisonProduct = {
  id?: string
  metadata?: { unit?: unknown; pack_size?: unknown } | null
  variants?: {
    id: string
    title?: string
    product_id?: string
    metadata?: { denomination?: unknown; unit?: unknown } | null
    options?: unknown[]
    manage_inventory?: boolean
    allow_backorder?: boolean
    inventory_quantity?: number | null
    calculated_price?: {
      calculated_amount?: number | null
      currency_code?: string
      is_calculated_price_tax_inclusive?: boolean
    } | null
  }[]
}

const dollars = (cents: number) => "$" + (cents / 100).toFixed(2).replace(/\.00$/, "")

/** Work in thousandths of a denomination and cents. Reject excess precision instead of rounding inputs. */
function scaled(value: unknown, places: number) {
  if (typeof value !== "string" && typeof value !== "number") return 0
  const parts = /^(\d{1,7})(?:\.(\d+))?$/.exec(String(value))
  if (!parts || (parts[2]?.length ?? 0) > places) return 0
  return Number(parts[1] + (parts[2] ?? "").padEnd(places, "0"))
}

export function compareSizes(product: ComparisonProduct, settings: ComparisonSettings): Record<string, string> {
  const unit = product.metadata?.unit
  const pack = product.metadata?.pack_size
  if (!product.id || !settings.enabled || !comparisonSettings.safeParse(settings).success ||
      (unit !== "g" && unit !== "oz") || (pack != null && pack !== 1 && pack !== "1")) return {}

  const sizes = (product.variants ?? []).flatMap(v => {
    const price = v.calculated_price
    const stock = v.inventory_quantity
    const denomination = scaled(v.metadata?.denomination, 3)
    // A title can contradict the stored facts, but can never supply a missing fact.
    const title = /^(\d+(?:\.\d+)?)\s*(oz|g)$/i.exec(v.title?.trim() ?? "")
    if (!v.id || v.product_id !== product.id || !denomination || !title || title[2].toLowerCase() !== unit ||
        scaled(title[1], 3) !== denomination || (v.metadata?.unit != null && v.metadata.unit !== unit) ||
        (v.options?.length ?? 0) > 1 || !v.manage_inventory || v.allow_backorder !== false ||
        stock == null || !Number.isSafeInteger(stock) || stock < 1 || price?.currency_code !== "usd" ||
        typeof price.is_calculated_price_tax_inclusive !== "boolean" || typeof price.calculated_amount !== "number") return []
    const cents = scaled(price.calculated_amount, 2)
    // Catalog ounces are 28 g, matching the chips and shared stock kits.
    const mg = denomination * (unit === "oz" ? 28 : 1)
    return cents ? [{ id: v.id, mg, cents, stock, tax: price.is_calculated_price_tax_inclusive, label: formatSize(denomination / 1000, unit) }] : []
  }).sort((a, b) => a.mg - b.mg)

  const lines: Record<string, string> = {}
  for (const small of sizes) {
    for (const large of sizes) {
      const count = large.mg / small.mg
      if (count < 2 || !Number.isInteger(count) || count > small.stock || small.tax !== large.tax ||
          large.cents <= small.cents || !Number.isSafeInteger(count * small.cents)) continue
      const saving = count * small.cents - large.cents
      if (saving < settings.minimum_cents) continue
      const packs = ["", "", "two", "three", "four", "five", "six", "seven", "eight"][count] ?? `${count} ×`
      // Same words as the size chips ("1 oz", "3.5 g"), never a second unit.
      lines[small.id] = `${large.label} is ${dollars(large.cents)}: ${dollars(large.cents - small.cents)} more than ${small.label}, ${dollars(saving)} less than ${packs} ${small.label} packs`
      break
    }
  }
  return lines
}
