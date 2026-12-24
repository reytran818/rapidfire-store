import { HEALTH_FLAGS, type HealthFlag, type HealthReport } from "./evaluate"

// The weekly record of the catalog health summary, and the week-on-week change. Pure.

export type SnapshotData = {
  week_key: string
  taken_at: Date
  counts: HealthReport["counts"]
  published_checked: number
  published_with_issues: number
  summary: Record<HealthFlag, number>
  draft_checked: number
  draft_with_issues: number
  draft_summary: Record<HealthFlag, number>
}

/** Counts only, from one report per status. */
export function buildSnapshot(published: HealthReport, drafts: HealthReport, weekKey: string, takenAt: Date): SnapshotData {
  return {
    week_key: weekKey,
    taken_at: takenAt,
    counts: published.counts,
    published_checked: published.checked,
    published_with_issues: published.with_issues,
    summary: published.summary,
    draft_checked: drafts.checked,
    draft_with_issues: drafts.with_issues,
    draft_summary: drafts.summary,
  }
}

export type HistoryRow = {
  week_key: string
  taken_at: string
  published_checked: number
  published_with_issues: number
  draft_checked: number
  draft_with_issues: number
  summary: Record<HealthFlag, number>
  /** Change since the previous stored week (negative = better). Null for the oldest row. */
  change: { published_with_issues: number; summary: Record<HealthFlag, number> } | null
}

type StoredRow = Omit<SnapshotData, "taken_at" | "counts" | "draft_summary"> & { taken_at: Date | string }

const flagCount = (summary: Partial<Record<HealthFlag, number>> | null | undefined, flag: HealthFlag) => Number(summary?.[flag] ?? 0)

/** Newest first, each row with its change against the next older stored week. A flag added later counts as 0 before. */
export function withChanges(rows: ReadonlyArray<StoredRow>): HistoryRow[] {
  const ordered = [...rows].sort((a, b) => b.week_key.localeCompare(a.week_key))
  return ordered.map((row, i) => {
    const prev = ordered[i + 1]
    return {
      week_key: row.week_key,
      taken_at: new Date(row.taken_at).toISOString(),
      published_checked: row.published_checked,
      published_with_issues: row.published_with_issues,
      draft_checked: (row as { draft_checked?: number }).draft_checked ?? 0,
      draft_with_issues: (row as { draft_with_issues?: number }).draft_with_issues ?? 0,
      summary: Object.fromEntries(HEALTH_FLAGS.map((f) => [f, flagCount(row.summary, f)])) as Record<HealthFlag, number>,
      change: prev
        ? {
            published_with_issues: row.published_with_issues - prev.published_with_issues,
            summary: Object.fromEntries(HEALTH_FLAGS.map((f) => [f, flagCount(row.summary, f) - flagCount(prev.summary, f)])) as Record<HealthFlag, number>,
          }
        : null,
    }
  })
}
