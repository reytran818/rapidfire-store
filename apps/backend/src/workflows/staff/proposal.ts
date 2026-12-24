import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { writeProposal, type ProposalInputData } from "../../lib/staff/proposals"

type Input = { change: ProposalInputData; actor: string }
const writeStaffProposalStep = createStep("write-staff-proposal", async (input: Input, { container }) =>
  new StepResponse(await writeProposal(container, input.change, input.actor)))
export const staffProposalWorkflow = createWorkflow({ name: "staff-proposal", store: false }, (input: Input) =>
  new WorkflowResponse(writeStaffProposalStep(input)))
