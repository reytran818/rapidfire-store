import { createWorkflow, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { repairLinksStep, writeAssignmentStep, writeReassignmentStep, type LinkScope, type WriteAssignmentInput, type WriteReassignmentInput } from "./steps"

// Put an order on a shipping account: the assignment row, decided and written in one locked transaction (history kept),
// marked "links pending". The links are made to match afterwards by `repairShippingAccountLinksWorkflow`.
// Workflow storage stays off: inputs hold customer ids and match digests.
export const assignShippingAccountWorkflow = createWorkflow(
  { name: "assign-shipping-account", store: false },
  (input: WriteAssignmentInput) => new WorkflowResponse(writeAssignmentStep(input))
)

// Explicit staff decision: this person ships on another account from now on (marked "links pending" like an assignment).
export const reassignShippingCustomerWorkflow = createWorkflow(
  { name: "reassign-shipping-customer", store: false },
  (input: WriteReassignmentInput) => new WorkflowResponse(writeReassignmentStep(input))
)

// Makes the order and customer links match the rows (the source of truth) and clears the markers. Idempotent.
export const repairShippingAccountLinksWorkflow = createWorkflow(
  { name: "repair-shipping-account-links", store: false },
  (input: { scope: LinkScope | null }) => new WorkflowResponse(repairLinksStep(input))
)
