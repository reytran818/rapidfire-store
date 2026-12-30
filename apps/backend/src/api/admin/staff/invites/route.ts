import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../lib/staff/gate"
import { actorOf, parseOrThrow } from "../../../../lib/staff/http"
import { emailStaffInvite } from "../../../../lib/staff/invite-email"
import { listStaffInvites, sendStaffInvite } from "../../../../lib/staff/invites"
import { ROLES } from "../../../../lib/staff/roles"

const Body = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: z.enum(ROLES) }).strict()

const actorType = (req: AuthenticatedMedusaRequest) => (req.auth_context?.actor_type === "api-key" ? "api-key" : "user") as "api-key" | "user"

// GET /admin/staff/invites -> pending staff invites with the role each carries and whether this caller may resend or
// revoke it. No tokens. Needs staff.invite (owner, manager).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json({ invites: await listStaffInvites(req.scope, { id: actorOf(req), type: actorType(req) }) })
}

// POST /admin/staff/invites { email, role } -> creates the invite, emails the accept link to the person (`emailed` says whether that worked) and
// returns its accept token once. A manager may only
// invite for roles below manager (owner decision 2026-12-04); the gate writes the activity-log row (role, never the email).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { email, role } = parseOrThrow(Body, req.body)
  const { invite, token } = await sendStaffInvite(req.scope, { id: actorOf(req), type: actorType(req) }, email, role)
  annotateAudit(res, { action: "staff.invite_sent", targetType: "invite", targetId: invite.id, summary: `staff invite sent for role ${role}`, changes: { role } })
  res.status(201).json({ invite, token, emailed: await emailStaffInvite(req.scope, invite, token) })
}
