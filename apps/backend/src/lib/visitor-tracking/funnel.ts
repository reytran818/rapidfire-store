// Funnel maths. A visitor's depth is the furthest stage they reached
// (0 visit, 1 product view, 2 add to cart, 3 begin checkout, 4 purchase).
// A stage counts everyone at that depth or deeper, so a shopper who adds to the
// bag straight from a tile (no product view) still counts as having reached the
// product-view stage, and the funnel is always non-increasing.

export const FUNNEL_STAGES = ["visit", "product_view", "add_to_cart", "begin_checkout", "purchase"] as const
export type FunnelStage = (typeof FUNNEL_STAGES)[number]

const DEPTH_OF: Record<string, number> = {
  page_view: 0,
  search: 0,
  login: 0,
  signup: 0,
  product_view: 1,
  add_to_cart: 2,
  begin_checkout: 3,
  purchase: 4,
}

/** Stage depth of an event type (unknown types count as a plain visit). */
export function depthOfEventType(type: string): number {
  return DEPTH_OF[type] ?? 0
}

export type FunnelRow = {
  stage: FunnelStage
  visitors: number
  /** Share of the previous stage that reached this one (null for the first stage or an empty previous stage). */
  step_rate: number | null
  /** Share of all visitors that reached this stage (null when there are no visitors). */
  overall_rate: number | null
}

const rate = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 10_000) / 10_000 : null)

/** `depthCounts[d]` = visitors whose furthest stage is d. */
export function buildFunnel(depthCounts: readonly number[]): FunnelRow[] {
  const counts = FUNNEL_STAGES.map((_, i) => Math.max(0, Math.floor(depthCounts[i] ?? 0)))
  const reached = counts.map((_, i) => counts.slice(i).reduce((a, b) => a + b, 0))
  return FUNNEL_STAGES.map((stage, i) => ({
    stage,
    visitors: reached[i],
    step_rate: i === 0 ? null : rate(reached[i], reached[i - 1]),
    overall_rate: rate(reached[i], reached[0]),
  }))
}

/** Depth counts from per-visitor furthest depths. */
export function depthCountsFromDepths(depths: Iterable<number>): number[] {
  const counts = [0, 0, 0, 0, 0]
  for (const d of depths) {
    const depth = Math.min(4, Math.max(0, Math.floor(d)))
    counts[depth]++
  }
  return counts
}
