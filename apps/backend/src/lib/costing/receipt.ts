import { CostInputError, mulDivRound, parseDollarsToMicro, toSafeNumber } from "./micro"

// Cost at receiving and the weighted (moving) average.
//
// Stock units: a half-gram pool counts half-grams (1 g = 2, 1 oz = 56, 1 lb = 896); a pack or single-size item
// counts its own units. A receipt's cost is entered per lb, oz or g (half-gram pools) or per unit (everything else)
// and stored as the receipt's TOTAL in micro-cents, so the per-half-gram price (a repeating decimal) is never stored.
//
// Average (the owner default, DECISIONS.md "Cost method"): a running pair {value_micro, units}. A costed receipt of
// `q` units for `total` micro-cents on an item with `onHand` units in stock gives
//   value' = round(onHand * value / units) + total      units' = onHand + q
// i.e. the average of what is on the shelf now and the new lot. Sales do not change the average. A receipt without a
// cost leaves the pair untouched (its units are "cost unknown" until the next costed receipt averages them in).
// With no previous average the new average is the lot's own cost: stock that arrived without a cost is not diluted in.

export const HALF_GRAMS_PER: Record<string, number> = { g: 2, oz: 56, lb: 896 }

export type CostUnit = "g" | "oz" | "lb" | "unit"

export function parseCostUnit(raw: string | null | undefined, stockUnit: "half_gram" | null | undefined, rowUnit?: string | null): CostUnit {
  const text = (raw ?? "").trim().toLowerCase().replace(/^per\s*/, "").replace(/^\//, "")
  const alias: Record<string, CostUnit> = { g: "g", gram: "g", grams: "g", oz: "oz", ounce: "oz", ounces: "oz", lb: "lb", lbs: "lb", pound: "lb", pounds: "lb", unit: "unit", units: "unit", each: "unit", ea: "unit", pack: "unit", ct: "unit" }
  if (!text) {
    if (stockUnit === "half_gram") {
      const fallback = (rowUnit ?? "").toLowerCase()
      if (fallback === "g" || fallback === "oz" || fallback === "lb") return fallback
      throw new CostInputError("Say whether the cost is per lb, per oz or per g.")
    }
    return "unit"
  }
  const unit = alias[text]
  if (!unit) throw new CostInputError(`"${raw}" is not a cost unit (use lb, oz, g or unit).`)
  if (stockUnit === "half_gram" && unit === "unit") throw new CostInputError("Flower is costed per lb, oz or g, not per unit.")
  if (stockUnit !== "half_gram" && unit !== "unit") throw new CostInputError("Weight costs (lb, oz, g) apply only to flower sold by weight. Use a cost per unit.")
  return unit
}

export type ReceiptCostInput = {
  cost: string | number
  cost_unit?: string | null
  /** Inventory units added by this receipt (half-grams for a weight pool). Must be > 0. */
  units: number
  stock_unit?: "half_gram" | null
  /** Inventory units per unit of the row's quantity (a size that uses N shared units). 1 for weight rows. */
  factor?: number
  /** The row's own unit column, used as the default cost unit for weight rows. */
  row_unit?: string | null
}

export type ReceiptCost = {
  total_micro: number
  cost_unit: CostUnit
  /** The entered price in micro-cents per cost unit. */
  entered_micro: number
}

export function receiptCost(input: ReceiptCostInput): ReceiptCost {
  if (!Number.isSafeInteger(input.units) || input.units <= 0) throw new CostInputError("A cost needs a quantity received.")
  const unit = parseCostUnit(input.cost_unit, input.stock_unit, input.row_unit)
  const entered = parseDollarsToMicro(input.cost)
  const per = unit === "unit" ? BigInt(input.factor && input.factor > 0 ? input.factor : 1) : BigInt(HALF_GRAMS_PER[unit])
  const total = mulDivRound(entered, BigInt(input.units), per)
  return { total_micro: toSafeNumber(total, "total cost"), cost_unit: unit, entered_micro: toSafeNumber(entered) }
}

export type AverageState = { value_micro: number; units: number }

export type ReceiptEffect = {
  /** What the average was before and is after (null before = there was none). */
  before: AverageState | null
  after: AverageState | null
  /** Costed units in this receipt and its total. */
  units: number
  total_micro: number
}

/** Pure: the new average after a receipt. `total_micro` null = a receipt without a cost (average untouched). */
export function applyReceipt(
  current: AverageState | null,
  onHandBefore: number,
  receivedUnits: number,
  totalMicro: number | null
): ReceiptEffect {
  if (totalMicro === null) return { before: current, after: current, units: receivedUnits, total_micro: 0 }
  if (!Number.isSafeInteger(receivedUnits) || receivedUnits <= 0) throw new CostInputError("A costed receipt needs a positive quantity.")
  if (!current || current.units <= 0) {
    return { before: current, after: { value_micro: totalMicro, units: receivedUnits }, units: receivedUnits, total_micro: totalMicro }
  }
  const held = Math.max(0, onHandBefore)
  const carried = toSafeNumber(mulDivRound(BigInt(held), BigInt(current.value_micro), BigInt(current.units)))
  return {
    before: current,
    after: { value_micro: carried + totalMicro, units: held + receivedUnits },
    units: receivedUnits,
    total_micro: totalMicro,
  }
}

/** The average cost of one inventory unit as a rational (value / units), or null when no cost is known. */
export function averageOf(state: AverageState | null | undefined): AverageState | null {
  return state && state.units > 0 ? state : null
}

/** Micro-cents for `quantity` units at the average, rounded half up once. */
export function costOfUnits(state: AverageState | null | undefined, quantity: number): number | null {
  const avg = averageOf(state)
  if (!avg) return null
  return toSafeNumber(mulDivRound(BigInt(avg.value_micro), BigInt(Math.round(quantity * 1000)), BigInt(avg.units) * 1000n))
}

/** Per-unit micro-cents (rounded) for display only; never feed this back into sums. */
export function unitMicro(state: AverageState | null | undefined): number | null {
  return costOfUnits(state, 1)
}

/**
 * Undo of a receipt. Allowed only when the receipt is still the newest effect on the average (a later receipt was
 * averaged on top of it and cannot be peeled off honestly). Returns the state to restore or the reason it is kept.
 */
export function planReceiptUndo(
  receipt: { id: string; before: AverageState | null; after: AverageState | null },
  latestReceiptId: string | null
): { ok: true; restore: AverageState | null } | { ok: false; reason: string } {
  if (latestReceiptId !== receipt.id) {
    return { ok: false, reason: "A later receipt has been averaged in, so this cost was left as it is." }
  }
  return { ok: true, restore: receipt.before }
}
