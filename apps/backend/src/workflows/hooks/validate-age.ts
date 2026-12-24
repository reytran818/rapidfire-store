import { randomUUID } from "node:crypto"
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { cashAppCheckoutDeps, cashAppSessionsOf, releaseCashAppAdmission } from "../../modules/cashapp-payment/lib/abuse"
import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import { runCheckoutGuards } from "../../lib/checkout-validation"

// The one completeCartWorkflow validate handler (Medusa allows a single handler
// per hook). Every path that completes a cart goes through this workflow,
// including the OctoSwitch plugin's, the crypto re-check job and the storefront.
// Every checkout guard lives in src/lib/checkout-validation.ts:
//  - Age: the cart needs the signed 21+ record written by
//    POST /store/carts/:id/age-verification (signature and cart id are verified;
//    a record written straight into cart metadata is refused).
//  - Payment: in production the system payment provider is refused, so a
//    misconfigured region still cannot take free orders.
//  - Cash App: a canceled payment on an authorized session is refused, and one
//    buyer (email, customer or client IP) may hold at most
//    CASHAPP_MAX_OPEN_UNPAID open unpaid Cash App orders.
completeCartWorkflow.hooks.validate(({ cart }, context) => {
  const admission = {
    cart_id: cart.id,
    token: randomUUID(),
    workflow_id: context?.workflowId ?? null,
    transaction_id: context?.transactionId ?? null,
  }
  const work = runCheckoutGuards(
    cart as Parameters<typeof runCheckoutGuards>[0], context?.container, { admission }
  )
  const rollback = cart.completed_at ? undefined : {
    sessionIds: cashAppSessionsOf(cart).map((s) => s.id), token: admission.token,
  }
  return work ? work.then(() => new StepResponse(undefined, rollback)) : new StepResponse(undefined, rollback)
}, async (rollback, { container }) => {
  if (rollback?.sessionIds.length) {
    await releaseCashAppAdmission(cashAppCheckoutDeps(container), rollback.sessionIds, rollback.token)
  }
})
