// What a search reports to the buyer copilot's lost-demand signal (recordSearchDemand).

/**
 * The hit count to record. A search that found nothing records 0. A RELAXED search (filters were dropped
 * so the page is not empty) found only partial matches for what was asked, which is lost demand too: it is
 * recorded as a low-result search (1..lowResultHits, the cap the forecasting lane keeps) whatever the
 * partial count, so it shows as "asked for, only partly available" and not as a clean hit.
 */
export function demandHitCount(result: { total: number; relaxed: string[] }, lowResultHits: number): number {
  const total = Math.max(0, Math.floor(result.total))
  if (total === 0) {
    return 0
  }
  return result.relaxed.length > 0 ? Math.min(total, Math.max(1, lowResultHits)) : total
}
