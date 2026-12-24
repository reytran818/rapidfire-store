import { mulDivRound, toSafeNumber } from "./micro"
import { type AverageState, averageOf } from "./receipt"

// Unit cost of one sellable size (variant).
//
//  - prepackaged: bought ready to sell. Unit cost = the pool/item average x the units the size draws.
//  - in_house, weight pool: the pool's average per half-gram x the size's half-gram draw (the eighth's 7 half-grams),
//    PLUS packaging materials PLUS optional labour per unit.
//  - in_house, pack pool made from bulk ("Make units"): the pack pool's own average already carries the bulk share,
//    the materials and the labour recorded when the units were made, so the unit cost is that average x draw.
//
// A size marked in house with no bulk cost or a material without a price is "incomplete": it has NO cost number (null),
// never a made-up one, and the reasons say what is missing.

export type SizeMode = "prepackaged" | "in_house"

export type MaterialLine = {
  material_id: string
  name: string
  quantity: number
  /** Micro-cents per piece, null when the material has no price yet. */
  unit_micro: number | null
}

export type SizeCostInput = {
  mode: SizeMode
  /** The average of the inventory item(s) the size draws from, with how many units one sale draws. */
  draws: Array<{ average: AverageState | null; required_quantity: number; label?: string }>
  /** In-house weight pools: materials and labour added on top of the bulk share. */
  materials: MaterialLine[]
  labour_micro: number | null
  /** True when the pack pool carries materials and labour in its average (made with Make units). */
  carried_in_pool?: boolean
}

export type SizeCostParts = { bulk_micro: number; materials_micro: number; labour_micro: number }

export type SizeCost = {
  /** null = cost incomplete. */
  total_micro: number | null
  parts: SizeCostParts | null
  incomplete: string[]
}

export function sizeUnitCost(input: SizeCostInput): SizeCost {
  const incomplete: string[] = []
  let bulk = 0n
  if (input.draws.length === 0) incomplete.push("No stock item is linked to this size.")
  for (const draw of input.draws) {
    const avg = averageOf(draw.average)
    if (!avg) {
      incomplete.push(input.mode === "in_house" ? "No bulk cost yet: receive the bulk stock with a cost." : "No cost entered for this stock yet.")
      continue
    }
    bulk += mulDivRound(BigInt(avg.value_micro), BigInt(draw.required_quantity), BigInt(avg.units))
  }
  let materials = 0n
  let labour = 0n
  if (input.mode === "in_house" && !input.carried_in_pool) {
    if (input.materials.length === 0) incomplete.push("No packaging materials chosen.")
    for (const m of input.materials) {
      if (m.unit_micro === null) incomplete.push(`${m.name} has no cost yet.`)
      else materials += BigInt(m.unit_micro) * BigInt(Math.round(m.quantity * 1000)) / 1000n
    }
    labour = BigInt(input.labour_micro ?? 0)
  }
  if (incomplete.length > 0) return { total_micro: null, parts: null, incomplete: [...new Set(incomplete)] }
  const parts = { bulk_micro: toSafeNumber(bulk), materials_micro: toSafeNumber(materials), labour_micro: toSafeNumber(labour) }
  return { total_micro: parts.bulk_micro + parts.materials_micro + parts.labour_micro, parts, incomplete: [] }
}

/** Margin of a price (cents) over a unit cost (micro-cents): { profit_cents, margin_percent } or nulls when unknown. */
export function marginAt(priceCents: number | null, costMicro: number | null): { profit_cents: number | null; margin_percent: number | null } {
  if (priceCents === null || costMicro === null || priceCents <= 0) return { profit_cents: null, margin_percent: null }
  const profitMicro = BigInt(priceCents) * 1_000_000n - BigInt(costMicro)
  const profit = toSafeNumber(mulDivRound(profitMicro, 1n, 1_000_000n))
  // percent with one decimal, half up
  const tenths = toSafeNumber(mulDivRound(profitMicro * 1000n, 1n, BigInt(priceCents) * 1_000_000n))
  return { profit_cents: profit, margin_percent: tenths / 10 }
}

/**
 * Cost of a "Make units" run: the bulk grams drawn at the bulk average, plus materials and labour per unit. Per
 * unit cost goes into the pack pool as one costed receipt of `quantity` units.
 */
export function makeUnitsCost(input: {
  bulk_average: AverageState | null
  /** Half-grams of bulk drawn per finished unit. */
  bulk_half_grams_per_unit: number
  quantity: number
  materials: MaterialLine[]
  labour_micro: number | null
}): { total_micro: number; parts: { bulk_micro: number; materials_micro: number; labour_micro: number } } | { error: string } {
  const avg = averageOf(input.bulk_average)
  if (!avg) return { error: "The bulk stock has no cost yet. Receive it with a cost first." }
  const missing = input.materials.find((m) => m.unit_micro === null)
  if (missing) return { error: `${missing.name} has no cost yet.` }
  const q = BigInt(input.quantity)
  const bulk = mulDivRound(BigInt(avg.value_micro), BigInt(input.bulk_half_grams_per_unit) * q, BigInt(avg.units))
  let materials = 0n
  for (const m of input.materials) materials += BigInt(m.unit_micro as number) * BigInt(Math.round(m.quantity * 1000)) * q / 1000n
  const labour = BigInt(input.labour_micro ?? 0) * q
  const parts = { bulk_micro: toSafeNumber(bulk), materials_micro: toSafeNumber(materials), labour_micro: toSafeNumber(labour) }
  return { total_micro: parts.bulk_micro + parts.materials_micro + parts.labour_micro, parts }
}
