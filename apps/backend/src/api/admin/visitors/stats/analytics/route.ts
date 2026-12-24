import { MedusaError } from "@medusajs/framework/utils"
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { canReadAnalytics } from "../../../../../lib/visitor-tracking/analytics/access"
import { parseAnalyticsQuery } from "../../../../../lib/visitor-tracking/analytics/range"
import { analyticsCsv } from "../../../../../lib/visitor-tracking/analytics/csv"
import { visitorAnalyticsWorkflow } from "../../../../../workflows/visitor-analytics"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.setHeader("X-Content-Type-Options", "nosniff")
  if (!(await canReadAnalytics(req))) {
    res.status(403).json({ message: "Analytics requires an assigned owner or manager account." })
    return
  }
  let input: ReturnType<typeof parseAnalyticsQuery>
  try {
    input = parseAnalyticsQuery(req.query)
    if (req.query.format !== undefined && !["json", "csv"].includes(String(req.query.format)))
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid format")
  } catch {
    res.status(400).json({ message: "Choose valid dates (up to 366 days) and valid event filters." })
    return
  }
  try {
    const { result } = await visitorAnalyticsWorkflow(req.scope).run({ input })
    if (req.query.format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8")
      res.setHeader("Content-Disposition", `attachment; filename="analytics-${input.view}-${input.current.from}.csv"`)
      res.send(analyticsCsv(result))
    } else res.json(result)
  } catch {
    // Database errors can contain bound location data. Never forward or log their message.
    res.status(503).json({ message: "Analytics could not load. Try a shorter date range or retry." })
  }
}
