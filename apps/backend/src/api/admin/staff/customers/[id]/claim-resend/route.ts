import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { resendClaimEmail } from "../../../../../../lib/email/claim-resend"
import { isValidId } from "../../../../../../lib/recommendations/http"
import { annotateAudit } from "../../../../../../lib/staff/gate"

// POST /admin/staff/customers/:id/claim-resend   (no body)
// Owner or manager (`customers.export`, which only those two roles hold). Issues a fresh claim email to an imported customer who never set a password,
// under the existing hourly limit. Answers:
//   200 { status: "sent", claim_status }
//   429 { status: "throttled", claim_status }  the limit holds; `throttle_clears_at` says when
//   409 customer is not an unclaimed import (already claimed, or an ordinary account)
//   404 no such customer
//   502 { status: "not_sent", reason }  email is switched off, suppressed or the provider failed
// The address is always the one on the customer record; the response never shows it in full.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.params.id
  if (!isValidId(customerId)) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Customer not found")
  }
  const outcome = await resendClaimEmail(req.scope as never, customerId)
  res.setHeader("Cache-Control", "private, no-store")
  annotateAudit(res, {
    action: "customers.claim_resent",
    targetType: "customer",
    targetId: customerId,
    summary: `claim email resend: ${outcome.result}`,
  })

  switch (outcome.result) {
    case "not_found":
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "Customer not found")
    case "not_unclaimed":
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        outcome.status.state === "claimed"
          ? "This customer has already claimed the account. Use Forgot password if they cannot sign in."
          : outcome.status.state === "no_login"
            ? "This imported customer has no login on the address on file."
            : "This customer is not an imported account with an unclaimed login."
      )
    case "throttled":
      res.status(429).json({ status: "throttled", claim_status: outcome.status })
      return
    case "not_sent":
      res.status(502).json({ status: "not_sent", reason: outcome.reason, claim_status: outcome.status })
      return
    default:
      res.json({ status: "sent", claim_status: outcome.status })
  }
}
