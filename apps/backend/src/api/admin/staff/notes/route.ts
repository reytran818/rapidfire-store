import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../lib/staff/gate"
import { actorOf, intParam, parseOrThrow, strParam } from "../../../../lib/staff/http"
import { cleanNoteBody, isNoteTarget, loadTarget, NOTE_MAX_CHARS, NOTE_TARGETS } from "../../../../lib/staff/notes"
import { roleOf } from "../../../../lib/staff/role-lookup"
import { LEGACY_ROLE, roleCan } from "../../../../lib/staff/roles"
import { staffService } from "../../../../lib/staff/service"
import { displayName, usersById } from "../../../../lib/staff/users"

import { CloseProposalInput, ProposalInput, proposalOf, proposalText } from "../../../../lib/staff/proposals"
import { staffProposalWorkflow } from "../../../../workflows/staff/proposal"

const Body = z
  .object({
    target_type: z.enum(NOTE_TARGETS),
    target_id: z.string().trim().min(3).max(100),
    body: z.string().max(NOTE_MAX_CHARS + 500),
  })
  .strict()

// GET /admin/staff/notes?target_type=order|customer&target_id=...   newest first, max 100
// POST /admin/staff/notes { target_type, target_id, body }          append a note (needs `orders.notes`)
// STAFF ONLY: customers can never read these (own table, no module link, nothing in order/customer metadata).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = actorOf(req)
  const role = req.auth_context.actor_type === "user" ? await roleOf(req.scope, actor)
    : req.auth_context.actor_type === "api-key" ? (await staffService(req.scope).listStaffApiKeyRoles({ api_key_id: actor }, { take: 1 }))[0]?.role ?? LEGACY_ROLE
      : "unknown"
  const canReview = roleCan(role, "staff.manage")
  if (req.query.kind === "proposal") {
    const limit = intParam(req.query.limit, 30, 1, 100)
    const offset = intParam(req.query.offset, 0, 0, 1000000)
    const open = req.query.open === "1" || req.query.open === "true"
    const filters = { kind: open ? "proposal" : { $in: ["proposal", "proposal_closed"] }, ...(!canReview ? { author_id: actor } : {}) }
    const [notes, count] = await staffService(req.scope).listAndCountStaffNotes(filters, { take: limit, skip: offset, order: { created_at: "DESC", id: "DESC" } })
    res.json({ notes: notes.map(proposalView), count, limit, offset })
    return
  }
  const type = strParam(req.query.target_type, 20)
  const id = strParam(req.query.target_id)
  if (!isNoteTarget(type) || !id) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "target_type (order or customer) and target_id are required")
  }
  const notes = await staffService(req.scope).listStaffNotes(
    // stock_ok is the automatic "checked, nothing wrong" marker of the stock check (lib/inventory/oversold-order.ts): not shown.
    { target_type: type, target_id: id, kind: { $ne: "stock_ok" },
      ...(!canReview ? { $or: [{ kind: { $nin: ["proposal", "proposal_closed"] } }, { author_id: actor }] } : {}),
    },
    { take: 100, order: { created_at: "DESC" } }
  )
  const users = await usersById(req.scope, notes.map((n) => n.author_id ?? ""))
  res.json({
    notes: notes.map((n) => ({
      id: n.id,
      body: proposalOf(n) ? proposalText(proposalOf(n)!) : n.body,
      proposal: proposalOf(n),
      status: n.kind === "proposal" ? "open" : n.kind === "proposal_closed" ? "closed" : null,
      kind: n.kind,
      created_at: n.created_at,
      author: n.author_id ? displayName(users.get(n.author_id), n.author_id) : "System",
    })),
  })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = actorOf(req)
  const raw = req.body as Record<string, unknown> | undefined
  if (raw?.kind === "proposal" || raw?.action === "close_proposal") {
    const change = raw.action === "close_proposal" ? parseOrThrow(CloseProposalInput, raw) : parseOrThrow(ProposalInput, raw)
    const { result } = await staffProposalWorkflow(req.scope).run({ input: { change, actor } })
    annotateAudit(res, { action: "proposal." + result.status, targetType: result.target_type, targetId: result.target_id, summary: `proposal ${result.id} ${result.status}; no money or email action` })
    res.status("action" in change ? 200 : 201).json({ proposal: result })
    return
  }
  const input = parseOrThrow(Body, req.body)
  const body = cleanNoteBody(input.body)
  await loadTarget(req.scope, input.target_type, input.target_id)
  const note = await staffService(req.scope).createStaffNotes({
    target_type: input.target_type,
    target_id: input.target_id,
    body,
    author_id: actor,
    kind: "manual",
  })
  annotateAudit(res, {
    action: "notes.added",
    targetType: input.target_type,
    targetId: input.target_id,
    summary: `note added (${body.length} characters)`,
  })
  res.status(201).json({ note: { id: note.id, body, kind: "manual", created_at: note.created_at } })
}

function proposalView(n: { id: string; body: string; kind: string; target_type: string; target_id: string; created_at: Date }) {
  const proposal = proposalOf(n)
  return { id: n.id, target_type: n.target_type, target_id: n.target_id, kind: "proposal", status: n.kind === "proposal" ? "open" : "closed", proposal, body: proposal ? proposalText(proposal) : "Unreadable proposal; review the original staff note", created_at: n.created_at }
}
