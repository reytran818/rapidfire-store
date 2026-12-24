import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { consentIndex } from "../../../../lib/campaigns/audience"
import { lifecycleService } from "../../../../lib/email/preferences"
import { customersCsv } from "../../../../lib/exports/csv"
import { loadCustomers } from "../../../../lib/exports/load"
import { dbOf } from "../../../../lib/inventory/settle"
import { cachedOrderFacts, loadTesterSets } from "../../../../lib/reports/facts"
import { parseOrThrow } from "../../inventory-ops/helpers"
import { logExport, requirePiiAcknowledgement, sendCsv } from "../helpers"

const Query = z.object({
  exclude_testers: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
})

// GET /admin/exports/customers?confirm_pii=true&exclude_testers=true
// Customers with contact details, loyalty tier, paid-order count, lifetime revenue and last paid order.
// PERSONAL DATA: admin only, needs confirm_pii=true, logged by count and actor. Staff-only notes and
// legacy internal fields are never included. marketing_consent (none|pending|confirmed) and suppressed (yes|no) come from the
// consent tables, never from customer metadata.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  requirePiiAcknowledgement(req)
  const q = parseOrThrow(Query, req.query)
  const db = dbOf(req.scope)
  const [customers, facts, testers, consent] = await Promise.all([
    loadCustomers(db),
    cachedOrderFacts(req.scope),
    loadTesterSets(req.scope),
    consentIndex(lifecycleService(req.scope)),
  ])
  const csv = customersCsv(customers, facts, { ...q, tester_customer_ids: testers.customerIds, consent })
  await logExport(req, "customers", customers.length)
  sendCsv(res, "customers.csv", csv)
}
