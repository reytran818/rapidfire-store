import { createHash } from "node:crypto"
import { FixedWindowLimiter } from "../../../lib/rate-limit"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { normaliseReport, reportFingerprint } from "../../../lib/client-errors/scrub"

// POST /store/client-errors  (publishable key; the storefront forwards its beacon here through /api/ce)
// Browser error beacon sink. OFF unless CLIENT_ERROR_REPORTING=true (then it answers 204 and keeps nothing). When
// on, a scrubbed one-line JSON record goes to the server log; nothing is stored in the database and nothing is sent
// to a third party. A report already seen in the last minute is dropped (the same bug from many browsers is one
// line). Deduplication and route limits are shared via Redis when REDIS_URL is configured.
// Always 204: a beacon ignores the answer and a bot learns nothing.
const seen = new FixedWindowLimiter(60_000, 1, 500, "client-errors-dedup")

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.status(204)
  if ((process.env.CLIENT_ERROR_REPORTING ?? "").trim().toLowerCase() !== "true") {
    res.end()
    return
  }
  const report = normaliseReport(req.body)
  if (report) {
    const key = createHash("sha256").update(reportFingerprint(report)).digest("hex")
    if ((await seen.hit(key)).allowed) {
      const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as { warn: (m: string) => void }
      logger.warn(`[client-error] ${JSON.stringify(report)}`)
    }
  }
  res.end()
}
