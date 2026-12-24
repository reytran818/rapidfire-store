import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { collectAudience } from "../../../../lib/campaigns/audience"
import { lifecycleService } from "../../../../lib/email/preferences"
import { audienceCsv } from "../../../../lib/exports/csv"
import { logExport, requirePiiAcknowledgement, sendCsv } from "../helpers"

// GET /admin/exports/audience?confirm_pii=true
// The opted-in audience: customer id and email of every address with CONFIRMED marketing consent that is not on the
// suppression list (the list the campaign page counts). PERSONAL DATA: needs customers.export (owner, manager) and
// confirm_pii=true; logged by count and actor, never the data.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  requirePiiAcknowledgement(req)
  const members = await collectAudience(lifecycleService(req.scope))
  await logExport(req, "audience", members.length)
  sendCsv(res, "opted-in-audience.csv", audienceCsv(members))
}
