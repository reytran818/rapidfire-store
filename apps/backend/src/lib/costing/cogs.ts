import { mulDivRound, toSafeNumber } from "./micro"

// Cost of goods sold. A snapshot of each order line's cost is written when the order is paid (see snapshot.ts), so a
// later receipt at a different price never rewrites past profit. Reporting reads snapshots only.

export type LineSnapshot = {
  quantity: number
  /** Total cost of the whole line in micro-cents at payment; null = cost unknown at the time. */
  cost_micro: number | null
  /** Units of this line that came back (received returns). */
  returned_quantity: number
}

/**
 * The cost still carried after returns: cost x (sold - returned) / sold. A refund with no returned goods keeps the
 * cost (the goods are gone); only goods that came back reduce it.
 */
export function effectiveLineCost(line: LineSnapshot): number | null {
  if (line.cost_micro === null) return null
  if (line.quantity <= 0) return 0
  const kept = Math.max(0, line.quantity - Math.max(0, line.returned_quantity))
  if (kept >= line.quantity) return line.cost_micro
  return toSafeNumber(mulDivRound(BigInt(line.cost_micro), BigInt(Math.round(kept * 1000)), BigInt(Math.round(line.quantity * 1000))))
}

export type OrderCost = {
  /** Sum of the known lines' cost (after returns). */
  cost_micro: number
  /** True only when the order has lines and every one of them has a known cost. */
  known: boolean
  unknown_lines: number
  lines: number
}

export function orderCost(lines: readonly LineSnapshot[]): OrderCost {
  let total = 0
  let unknown = 0
  for (const line of lines) {
    const cost = effectiveLineCost(line)
    if (cost === null) unknown++
    else total += cost
  }
  return { cost_micro: total, known: lines.length > 0 && unknown === 0, unknown_lines: unknown, lines: lines.length }
}

/** The breakdown of a line's cost, scaled for returns the same way. */
export function scaleParts(parts: { bulk_micro: number; materials_micro: number; labour_micro: number }, line: LineSnapshot) {
  const full = line.cost_micro
  const kept = effectiveLineCost(line)
  if (full === null || kept === null || full === 0) return { bulk_micro: 0, materials_micro: 0, labour_micro: 0 }
  const scale = (n: number) => toSafeNumber(mulDivRound(BigInt(n), BigInt(kept), BigInt(full)))
  return { bulk_micro: scale(parts.bulk_micro), materials_micro: scale(parts.materials_micro), labour_micro: scale(parts.labour_micro) }
}

/**
 * True only when the snapshot rows are exactly the order's current lines: the same line ids with the same quantities.
 * A line added or raised after payment (edit, exchange, claim) or a snapshot run that stopped midway makes the order's
 * cost UNKNOWN, never a cost that silently leaves a line out.
 */
export function snapshotsCoverLines(
  lines: ReadonlyArray<{ line_item_id: string; quantity: number }>,
  snapshots: ReadonlyArray<{ line_item_id: string; quantity: number }>
): boolean {
  if (lines.length === 0 || lines.length !== snapshots.length) return false
  const snap = new Map(snapshots.map((s) => [s.line_item_id, s.quantity]))
  if (snap.size !== snapshots.length) return false
  return lines.every((l) => snap.get(l.line_item_id) === l.quantity)
}
