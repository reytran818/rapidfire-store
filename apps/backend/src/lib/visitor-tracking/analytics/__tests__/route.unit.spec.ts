jest.mock("../access", () => ({ canReadAnalytics: jest.fn() }))
jest.mock("../../../../workflows/visitor-analytics", () => ({ visitorAnalyticsWorkflow: jest.fn() }))
import { GET } from "../../../../api/admin/visitors/stats/analytics/route"
import { canReadAnalytics } from "../access"
import { visitorAnalyticsWorkflow } from "../../../../workflows/visitor-analytics"

function response() {
  const out: { code: number; body: unknown; headers: Record<string, string> } = { code: 200, body: null, headers: {} }
  const res = {
    setHeader: (k: string, v: string) => {
      out.headers[k] = v
    },
    status: (n: number) => {
      out.code = n
      return res
    },
    json: (b: unknown) => {
      out.body = b
    },
    send: (b: unknown) => {
      out.body = b
    },
  }
  return { res, out }
}
beforeEach(() => jest.resetAllMocks())
it("refuses access before starting the read, including CSV", async () => {
  jest.mocked(canReadAnalytics).mockResolvedValue(false)
  const { res, out } = response()
  await GET({ query: { format: "csv" } } as never, res as never)
  expect(out.code).toBe(403)
  expect(visitorAnalyticsWorkflow).not.toHaveBeenCalled()
  expect(out.headers["Cache-Control"]).toBe("private, no-store")
})
it("rejects invalid filters without running a query", async () => {
  jest.mocked(canReadAnalytics).mockResolvedValue(true)
  const { res, out } = response()
  await GET({ query: { from: "2026-02-30" } } as never, res as never)
  expect(out.code).toBe(400)
  expect(visitorAnalyticsWorkflow).not.toHaveBeenCalled()
})
it("does not return a database error's bound sensitive data", async () => {
  jest.mocked(canReadAnalytics).mockResolvedValue(true)
  jest.mocked(visitorAnalyticsWorkflow).mockReturnValue({
    run: async () => {
      throw new Error("TEST sensitive query bindings")
    },
  } as never)
  const { res, out } = response()
  await GET({ query: {} } as never, res as never)
  expect(out.code).toBe(503)
  expect(JSON.stringify(out)).not.toContain("sensitive")
})
it("CSV uses the same aggregate result and escapes formulas", async () => {
  jest.mocked(canReadAnalytics).mockResolvedValue(true)
  jest
    .mocked(visitorAnalyticsWorkflow)
    .mockReturnValue({ run: async () => ({ result: { name: "=TEST()", count: 3 } }) } as never)
  const { res, out } = response()
  await GET({ query: { format: "csv", from: "2026-12-01", to: "2026-12-01" } } as never, res as never)
  expect(out.code).toBe(200)
  expect(out.body).toContain("'=TEST()")
  expect(out.headers["Content-Disposition"]).toContain("analytics-overview-2026-12-01.csv")
})
