import { REPORT_PAGE_SIZE, listAllReports, submitReviewReport } from "../report-flow"
import type { ReportDeps, ReportService } from "../report-flow"

type Row = { id: string; reporter_key: string; created_at: Date }

function fake(opts: { rows?: Row[]; review?: Record<string, unknown> | null } = {}) {
  const events: string[] = []
  const rows = [...(opts.rows ?? [])]
  let review: Record<string, unknown> | null = opts.review === undefined ? { id: "rev_1", product_id: "prod_1", status: "approved", moderated_at: null, staff_note: null } : opts.review
  const updates: Record<string, unknown>[] = []
  const service: ReportService = {
    listReviews: jest.fn(async () => { events.push("listReviews"); return review ? [review as never] : [] }),
    listReviewReports: jest.fn(async (_f, config) => {
      const c = config as { take: number; skip: number }
      events.push(`listReports:${c.skip}`)
      return rows.slice(c.skip, c.skip + c.take) as never
    }),
    createReviewReports: jest.fn(async (d) => { events.push("create"); rows.push({ id: `r${rows.length}`, reporter_key: d.reporter_key, created_at: new Date() }) }),
    updateReviews: jest.fn(async (d) => { events.push("update"); updates.push(d) }),
  }
  const deps: ReportDeps = {
    service,
    locked: async (run) => { events.push("lock:start"); try { return await run() } finally { events.push("lock:end") } },
    reporterKeyFor: async () => { events.push("key"); return "v:newest" },
    isUniqueViolation: (e) => (e as { unique?: boolean })?.unique === true,
  }
  return { deps, events, rows, updates, setReview: (r: Record<string, unknown> | null) => { review = r } }
}

const old = (i: number, prefix = "i"): Row => ({ id: `x${i}`, reporter_key: `${prefix}:${i}`, created_at: new Date(2026, 0, 1) })

describe("listAllReports", () => {
  it("pages through more than 1000 rows", async () => {
    const f = fake({ rows: Array.from({ length: 2500 }, (_, i) => old(i)) })
    const all = await listAllReports(f.deps.service, "rev_1")
    expect(all).toHaveLength(2500)
  })

  it("stops on an exact multiple of the page size", async () => {
    const f = fake({ rows: Array.from({ length: REPORT_PAGE_SIZE }, (_, i) => old(i)) })
    expect(await listAllReports(f.deps.service, "rev_1")).toHaveLength(REPORT_PAGE_SIZE)
  })
})

describe("submitReviewReport", () => {
  it("counts verified reporters hidden behind more than 1000 anonymous rows and returns the review to the queue", async () => {
    const rows = [...Array.from({ length: 1200 }, (_, i) => old(i)), { id: "v1", reporter_key: "v:a", created_at: new Date(2026, 1, 1) }, { id: "v2", reporter_key: "v:b", created_at: new Date(2026, 1, 1) }]
    const f = fake({ rows })
    await submitReviewReport(f.deps, "rev_1", "other")
    expect(f.updates).toHaveLength(1)
    expect(f.updates[0]).toMatchObject({ id: "rev_1", status: "pending", report_count: 1203 })
  })

  it("does the order lookup before the lock and writes only inside it", async () => {
    const f = fake()
    await submitReviewReport(f.deps, "rev_1", "other")
    const i = (e: string) => f.events.indexOf(e)
    expect(i("key")).toBeLessThan(i("lock:start"))
    expect(i("create")).toBeGreaterThan(i("lock:start"))
    expect(i("update")).toBeLessThan(i("lock:end"))
    expect(f.events.slice(0, i("lock:start")).includes("create")).toBe(false)
  })

  it("answers quietly and takes no lock for a review that is not public", async () => {
    const f = fake({ review: null })
    await submitReviewReport(f.deps, "rev_1", "other")
    expect(f.events).toEqual(["listReviews"])
  })

  it("writes nothing when staff took the review down while the reader was being checked", async () => {
    const f = fake()
    const original = f.deps.reporterKeyFor
    f.deps.reporterKeyFor = async (r) => { f.setReview(null); return original(r) }
    await submitReviewReport(f.deps, "rev_1", "other")
    expect(f.updates).toHaveLength(0)
    expect(f.rows).toHaveLength(0)
  })

  it("ignores a repeat report from the same reader", async () => {
    const f = fake()
    ;(f.deps.service.createReviewReports as jest.Mock).mockRejectedValueOnce({ unique: true })
    await submitReviewReport(f.deps, "rev_1", "other")
    expect(f.updates).toHaveLength(0)
  })

  it("rethrows other write errors", async () => {
    const f = fake()
    ;(f.deps.service.createReviewReports as jest.Mock).mockRejectedValueOnce(new Error("db down"))
    await expect(submitReviewReport(f.deps, "rev_1", "other")).rejects.toThrow("db down")
  })
})
