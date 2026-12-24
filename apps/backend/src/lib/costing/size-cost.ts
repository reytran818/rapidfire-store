import type { AverageState } from "./receipt"
import { type MaterialLine, type SizeCost, type SizeMode, sizeUnitCost } from "./unit-cost"

// Resolves the unit cost of a variant from the facts the database holds (kit links, averages, the size profile,
// materials). Pure: store.ts / snapshot.ts load the facts.

export type Draw = { inventory_item_id: string; required_quantity: number }
export type Profile = {
  variant_id: string
  mode: SizeMode
  bulk_inventory_item_id: string | null
  bulk_half_grams_per_unit: number | null
  labour_micro: number | null
  materials: Array<{ material_id: string; quantity: number }>
}
export type MaterialRow = { id: string; name: string; unit_micro: number | null; active: boolean }

export type CostFacts = {
  draws: ReadonlyMap<string, readonly Draw[]>
  averages: ReadonlyMap<string, AverageState & { last_supplier?: string | null }>
  profiles: ReadonlyMap<string, Profile>
  materials: ReadonlyMap<string, MaterialRow>
}

export type ResolvedSizeCost = SizeCost & { mode: SizeMode; supplier: string | null }

export function resolveSizeCost(variantId: string, facts: CostFacts): ResolvedSizeCost {
  const profile = facts.profiles.get(variantId)
  const mode: SizeMode = profile?.mode ?? "prepackaged"
  const draws = facts.draws.get(variantId) ?? []
  const materials: MaterialLine[] = (profile?.materials ?? []).map((line) => {
    const m = facts.materials.get(line.material_id)
    return { material_id: line.material_id, name: m?.name ?? "A removed material", quantity: line.quantity, unit_micro: m && m.active ? m.unit_micro : null }
  })
  const cost = sizeUnitCost({
    mode,
    draws: draws.map((d) => ({ average: facts.averages.get(d.inventory_item_id) ?? null, required_quantity: d.required_quantity })),
    materials,
    labour_micro: profile?.labour_micro ?? null,
    carried_in_pool: mode === "in_house" && !!profile?.bulk_inventory_item_id,
  })
  const supplier = draws.map((d) => facts.averages.get(d.inventory_item_id)?.last_supplier ?? null).find(Boolean) ?? null
  return { ...cost, mode, supplier }
}

export type LineIn = { line_item_id: string; variant_id: string | null; product_id: string | null; quantity: number }

export type SnapshotRow = {
  line_item_id: string
  variant_id: string | null
  product_id: string | null
  quantity: number
  cost_micro: number | null
  parts: { bulk_micro: number; materials_micro: number; labour_micro: number } | null
  supplier: string | null
  reason: string | null
}

/** The cost of each order line at this moment. A line whose cost cannot be established is stored as unknown, never zero. */
export function planLineSnapshots(lines: readonly LineIn[], facts: CostFacts): SnapshotRow[] {
  return lines.map((line) => {
    const base = { line_item_id: line.line_item_id, variant_id: line.variant_id, product_id: line.product_id, quantity: line.quantity }
    if (!line.variant_id) return { ...base, cost_micro: null, parts: null, supplier: null, reason: "Line has no product size." }
    const unit = resolveSizeCost(line.variant_id, facts)
    if (unit.total_micro === null || !unit.parts) return { ...base, cost_micro: null, parts: null, supplier: unit.supplier, reason: unit.incomplete.join(" ") || "No cost known." }
    const q = BigInt(Math.round(line.quantity))
    const scale = (n: number) => Number(BigInt(n) * q)
    const parts = { bulk_micro: scale(unit.parts.bulk_micro), materials_micro: scale(unit.parts.materials_micro), labour_micro: scale(unit.parts.labour_micro) }
    return { ...base, cost_micro: parts.bulk_micro + parts.materials_micro + parts.labour_micro, parts, supplier: unit.supplier, reason: null }
  })
}
