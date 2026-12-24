/**
 * Lines that left the bag since the last render, to slide out as "removed" copies. Only lines of the SAME cart count:
 * when the cart itself was replaced (another session's cart arrived), the old cart's lines were not removed by the
 * shopper and must not appear in the new cart's list, not even for one animation.
 */
export function removedLines<L extends { id: string }>(
  previous: { cartId: string | null; lines: L[] },
  current: { cartId: string | null; lines: L[] }
): { line: L; index: number }[] {
  if (previous.cartId !== current.cartId) return []
  const now = new Set(current.lines.map((l) => l.id))
  return previous.lines.map((line, index) => ({ line, index })).filter((g) => !now.has(g.line.id))
}
