import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { staffIpDigest, recordAudit } from "../../../lib/staff/audit"
import { MedusaError, ContainerRegistrationKeys } from "@medusajs/framework/utils"

/** The export holds personal data: the caller must say they know (the admin page asks first). */
export function requirePiiAcknowledgement(req: AuthenticatedMedusaRequest) {
  if (String(req.query.confirm_pii ?? "") !== "true") {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "This export contains customer personal information. Confirm that you will keep it private (confirm_pii=true)."
    )
  }
}

export function sendCsv(res: MedusaResponse, filename: string, body: string) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`)
  res.setHeader("Cache-Control", "no-store")
  res.send(body)
}

/**
 * One log line and one activity-log row per export: who asked and how many rows, never the data. The routes are GETs,
 * which the staff gate does not audit, so the row is written here. recordAudit never throws but returns null on
 * failure: then the export is refused (error) before any data is sent, so no personal data leaves unrecorded.
 */
export async function logExport(req: AuthenticatedMedusaRequest, kind: string, rows: number, path: string = `/admin/exports/${kind}`): Promise<void> {
  const actorId = req.auth_context?.actor_id ?? null
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as { info(m: string): void }
  logger.info(`[export] ${kind} rows=${rows} actor=${actorId ?? "unknown"}`)
  const id = await recordAudit(req.scope as never, {
    actorId,
    action: `export.${kind}`,
    outcome: "ok",
    source: "explicit",
    method: "GET",
    path,
    statusCode: 200,
    targetType: "export",
    targetId: kind,
    summary: `rows=${rows}`,
    ipDigest: staffIpDigest(req as never),
  })
  if (!id) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "could not record the export; try again", "export_audit_failed")
  }
}
