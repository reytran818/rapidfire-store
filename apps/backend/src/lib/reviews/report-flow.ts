import { statusAfterReport, reportsSince, verifiedReportsSince } from "./moderation"
import type { ReportRow } from "./moderation"

// Public "report this review" flow, kept free of Medusa so the tests drive it with fakes.
//
// Locking: the slow reads (is the review public, who is the reader and do they hold a paid order) run BEFORE any
// lock. Only the write section (create the report, count every report, update the review) runs inside `locked`,
// which the route wires to the data-requests write lock plus `review:<id>`, so one anonymous report never holds the
// global mutex across a whole request and never queues behind another reader's order lookup.

export const REPORT_PAGE_SIZE = 1000

type ReviewRecord = { id: string; product_id: string; status: string; moderated_at?: Date | string | null; staff_note?: string | null }

export type ReportService = {
  listReviews: (filters: Record<string, unknown>, config?: Record<string, unknown>) => Promise<ReviewRecord[]>
  listReviewReports: (filters: Record<string, unknown>, config?: Record<string, unknown>) => Promise<ReportRow[]>
  createReviewReports: (data: { review_id: string; reporter_key: string; reason: string }) => Promise<unknown>
  updateReviews: (data: Record<string, unknown>) => Promise<unknown>
}

/** Every report row of a review, page by page: a threshold computed from a truncated list could miscount. */
export async function listAllReports(service: ReportService, reviewId: string, pageSize = REPORT_PAGE_SIZE): Promise<ReportRow[]> {
  const all: ReportRow[] = []
  for (let skip = 0; ; skip += pageSize) {
    const page = await service.listReviewReports(
      { review_id: reviewId },
      { select: ["reporter_key", "created_at"], take: pageSize, skip, order: { id: "ASC" } }
    )
    all.push(...page)
    if (page.length < pageSize) return all
  }
}

export type ReportDeps = {
  service: ReportService
  /** Runs the write section under the data-requests write lock and the `review:<id>` lock. */
  locked: <T>(run: () => Promise<T>) => Promise<T>
  /** Reporter key of the current reader for this review (reads the reader's orders). Runs outside any lock. */
  reporterKeyFor: (review: ReviewRecord) => Promise<string>
  isUniqueViolation: (error: unknown) => boolean
}

export async function submitReviewReport(deps: ReportDeps, id: string, reason: string): Promise<void> {
  const { service } = deps
  const [seen] = await service.listReviews({ id, status: "approved" }, { take: 1 })
  // Same answer whether it never existed or is not public: a probe learns nothing.
  if (!seen) return
  const key = await deps.reporterKeyFor(seen)
  await deps.locked(async () => {
    // Re-read inside the lock: staff may have decided the review since.
    const [review] = await service.listReviews({ id, status: "approved" }, { take: 1 })
    if (!review) return
    try {
      await service.createReviewReports({ review_id: review.id, reporter_key: key, reason })
    } catch (error) {
      if (!deps.isUniqueViolation(error)) throw error
      return
    }
    const reports = await listAllReports(service, review.id)
    const status = statusAfterReport(review.status as never, verifiedReportsSince(reports, review.moderated_at))
    const patch: Record<string, unknown> = { id: review.id, report_count: reportsSince(reports, review.moderated_at), status }
    if (status !== review.status) {
      patch.staff_note = [review.staff_note, "Returned to the queue after reports from readers with a paid order."].filter(Boolean).join(" ")
    }
    await service.updateReviews(patch)
  })
}
