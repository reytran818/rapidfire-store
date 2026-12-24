import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { cleanNoteBody, loadTarget, NOTE_TARGETS } from "./notes"
import { staffService, type Scope } from "./service"

const reason = z.string().trim().min(1).max(1000)
const money = {
  amount_cents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency_code: z.string().regex(/^[a-z]{3}$/),
  reason,
}
export const Proposal = z.discriminatedUnion("type", [
  z.object({ type: z.literal("refund"), ...money }).strict(),
  z.object({ type: z.literal("credit"), ...money }).strict(),
  z.object({ type: z.literal("claim_resend"), reason }).strict(),
  z.object({ type: z.literal("owner_follow_up"), reason }).strict(),
])
export type ProposalData = z.infer<typeof Proposal>
export const ProposalInput = z.object({
  kind: z.literal("proposal"),
  target_type: z.enum(NOTE_TARGETS),
  target_id: z.string().trim().min(3).max(100),
  proposal: Proposal,
}).strict()
export const CloseProposalInput = z.object({ action: z.literal("close_proposal"), id: z.string().min(3).max(100) }).strict()
export type ProposalInputData = z.infer<typeof ProposalInput> | z.infer<typeof CloseProposalInput>

export function proposalOf(note: { kind: string; body: string }): ProposalData | null {
  if (note.kind !== "proposal" && note.kind !== "proposal_closed") return null
  try {
    const parsed = Proposal.safeParse(JSON.parse(note.body))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
export function proposalText(proposal: ProposalData): string {
  const amount = "amount_cents" in proposal ? ` ${(proposal.amount_cents / 100).toFixed(2)} ${proposal.currency_code.toUpperCase()}` : ""
  return `Proposal only: ${proposal.type.replace(/_/g, " ")}${amount}. ${proposal.reason}`
}

/** Drafts never call payment, rewards or email services. Closing only removes an item from the waiting list. */
export async function writeProposal(scope: Scope, input: ProposalInputData, actor: string) {
  const service = staffService(scope)
  if ("action" in input) {
    const [note] = await service.listStaffNotes({ id: input.id }, { take: 1 })
    if (!note || !proposalOf(note)) throw new MedusaError(MedusaError.Types.NOT_FOUND, "That proposal does not exist")
    if (note.kind === "proposal") await service.updateStaffNotes({ id: note.id, kind: "proposal_closed" })
    return { id: note.id, status: "closed", target_type: note.target_type, target_id: note.target_id }
  }
  await loadTarget(scope, input.target_type, input.target_id)
  const proposal = { ...input.proposal, reason: cleanNoteBody(input.proposal.reason) }
  if (proposal.type === "claim_resend" && input.target_type !== "customer") {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A claim resend proposal needs a customer")
  }
  if ("amount_cents" in proposal) {
    if (input.target_type !== "order") throw new MedusaError(MedusaError.Types.INVALID_DATA, "A money proposal needs an order")
    const { data } = await scope.resolve(ContainerRegistrationKeys.QUERY).graph({ entity: "order", fields: ["id", "currency_code"], filters: { id: input.target_id } })
    if (data[0]?.currency_code !== proposal.currency_code) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Use the order currency")
  }
  const note = await service.createStaffNotes({ target_type: input.target_type, target_id: input.target_id, kind: "proposal", body: JSON.stringify(proposal), author_id: actor })
  return { id: note.id, status: "open", target_type: note.target_type, target_id: note.target_id }
}
