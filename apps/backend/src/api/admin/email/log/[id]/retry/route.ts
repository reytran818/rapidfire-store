import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { retryNotification } from "../../../../../../lib/email/retry"

// POST /admin/email/log/:id/retry
// Replays the handler behind a FAILED email. Idempotent: only what has not succeeded is sent. The email is
// re-rendered from current data (bodies are not stored).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const outcome = await retryNotification(req.scope, req.params.id)
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  logger.info(`[email] admin retry of ${req.params.id}: ${outcome.ok ? outcome.status : outcome.reason}`)
  if (!outcome.ok) {
    res.status(outcome.reason === "not_found" ? 404 : 409).json(outcome)
    return
  }
  res.json(outcome)
}
