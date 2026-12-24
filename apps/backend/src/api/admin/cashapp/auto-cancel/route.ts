import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { runCashAppAutoCancel } from "../../../../modules/cashapp-payment/lib/auto-cancel"
import { actorId } from "../helpers"

const Body = z.object({ dry_run: z.boolean().optional() }).optional()

// POST /admin/cashapp/auto-cancel  { dry_run?: boolean }
//
// Runs the unpaid-order auto-cancel now (the same code as the scheduled job):
// cancels Cash App orders unpaid for CASHAPP_AUTO_CANCEL_HOURS. dry_run lists
// what would be canceled without changing anything.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  actorId(req)
  const parsed = Body.safeParse(req.body ?? {})
  const summary = await runCashAppAutoCancel(req.scope, {
    dryRun: parsed.success ? parsed.data?.dry_run === true : true,
  })
  res.json(summary)
}
