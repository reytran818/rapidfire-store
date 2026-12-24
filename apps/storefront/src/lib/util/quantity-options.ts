/** The quantities a cart line's select offers: 1 to `max` (at least 1), plus the line's own quantity if it is above that. */
export const quantityOptions = (max: number, current: number): number[] => {
  const top = Math.max(1, Math.floor(max))
  const list = Array.from({ length: top }, (_, i) => i + 1)
  if (Number.isInteger(current) && current > top) list.push(current)
  return list
}
