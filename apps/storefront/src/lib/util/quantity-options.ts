/** The quantities a cart line's select offers: 1 to `max`, plus the line's own quantity if it is above that. */
export const quantityOptions = (max: number, current: number): number[] => {
  const top = Math.max(0, Math.floor(max))
  const list = Array.from({ length: top }, (_, i) => i + 1)
  if (Number.isInteger(current) && current > top) list.push(current)
  return list
}

type Line = { id: string; variant_id?: string | null; quantity: number }

/** A bundle can consume units of the same size. Other sizes sharing a pool
 * are checked on the server before payment. */
export function availableToLine(line: Line, lines: Line[], stock: number | null | undefined) {
  if (stock == null) return Infinity
  const other = lines.reduce((sum, item) =>
    item.id !== line.id && item.variant_id === line.variant_id ? sum + item.quantity : sum, 0)
  return Math.max(0, stock - other)
}
