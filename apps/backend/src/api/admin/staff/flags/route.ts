import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../lib/staff/gate"
import { actorOf, intParam, parseOrThrow, strParam } from "../../../../lib/staff/http"
import { flagAllowed, FLAG_LABELS, FLAGS, isNoteTarget, loadTarget, NOTE_TARGETS } from "../../../../lib/staff/notes"
import { staffService } from "../../../../lib/staff/service"

const Body = z
  .object({
    action: z.enum(["set", "clear", "resolve"]),
    target_type: z.enum(NOTE_TARGETS),
    target_id: z.string().trim().min(3).max(100),
    flag: z.enum(FLAGS),
    reason: z.string().trim().max(300).nullable().optional(),
  })
  .strict()

type FlagRow = { id: string; target_type: string; target_id: string; flag: string; reason: string | null; set_by: string | null; created_at: Date; resolved_at: Date | null }

function view(row: FlagRow) {
  return {
    id: row.id,
    target_type: row.target_type,
    target_id: row.target_id,
    flag: row.flag,
    label: FLAG_LABELS[row.flag as keyof typeof FLAG_LABELS] ?? row.flag,
    reason: row.reason,
    set_at: row.created_at,
    resolved_at: row.resolved_at,
  }
}

// GET /admin/staff/flags?target_type=&target_id=         flags on one record
// GET /admin/staff/flags?flag=rep_follow_up&open=1       the follow-up queue (orders, newest first, max 100)
// POST /admin/staff/flags { action: set | clear | resolve, target_type, target_id, flag, reason? }
// `rep_follow_up` is only for canceled orders; `resolve` closes it, `clear` removes the flag.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = staffService(req.scope)
  const flag = strParam(req.query.flag, 30)
  if (flag && (FLAGS as readonly string[]).includes(flag) && !req.query.target_id) {
    const filters: Record<string, unknown> = { flag }
    if (req.query.open === "1" || req.query.open === "true") filters.resolved_at = null
    const limit = intParam(req.query.limit, 50, 1, 100)
    const rows = (await service.listStaffFlags(filters, { take: limit, order: { created_at: "DESC" } })) as unknown as FlagRow[]
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as {
      graph: (a: { entity: string; fields: string[]; filters: Record<string, unknown> }) => Promise<{ data: Array<{ id: string; display_id: number; status: string }> }>
    }
    const orderIds = rows.filter((r) => r.target_type === "order").map((r) => r.target_id)
    const orders = orderIds.length ? (await query.graph({ entity: "order", fields: ["id", "display_id", "status"], filters: { id: orderIds } })).data : []
    const byId = new Map(orders.map((o) => [o.id, o]))
    res.json({
      flags: rows.map((r) => ({ ...view(r), display_id: byId.get(r.target_id)?.display_id ?? null, order_status: byId.get(r.target_id)?.status ?? null })),
    })
    return
  }
  const type = strParam(req.query.target_type, 20)
  const id = strParam(req.query.target_id)
  if (!isNoteTarget(type) || !id) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "target_type and target_id are required")
  }
  const rows = (await service.listStaffFlags({ target_type: type, target_id: id }, { take: 20 })) as unknown as FlagRow[]
  res.json({ flags: rows.map(view) })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = actorOf(req)
  const input = parseOrThrow(Body, req.body)
  if (!flagAllowed(input.target_type, input.flag)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `The ${input.flag} flag does not apply to a ${input.target_type}`)
  }
  const target = await loadTarget(req.scope, input.target_type, input.target_id)
  if (input.flag === "rep_follow_up" && input.action === "set" && target.status !== "canceled") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "A rep follow-up is for canceled orders only")
  }
  const service = staffService(req.scope)
  const [existing] = await service.listStaffFlags({ target_type: input.target_type, target_id: input.target_id, flag: input.flag }, { take: 1 })
  const before = existing ? { on: true, resolved: !!existing.resolved_at } : { on: false }
  let after: { on: boolean; resolved?: boolean }
  if (input.action === "set") {
    if (existing) {
      await service.updateStaffFlags({ id: existing.id, reason: input.reason ?? existing.reason, resolved_at: null, resolved_by: null })
    } else {
      await service.createStaffFlags({ target_type: input.target_type, target_id: input.target_id, flag: input.flag, set_by: actor, reason: input.reason ?? null })
    }
    after = { on: true, resolved: false }
  } else if (input.action === "resolve") {
    if (!existing) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "That flag is not set")
    }
    await service.updateStaffFlags({ id: existing.id, resolved_at: new Date(), resolved_by: actor })
    after = { on: true, resolved: true }
  } else {
    if (existing) {
      await service.deleteStaffFlags(existing.id)
    }
    after = { on: false }
  }
  annotateAudit(res, {
    action: `flags.${input.action}`,
    targetType: input.target_type,
    targetId: input.target_id,
    summary: `${input.flag} ${input.action}`,
    changes: { flag: input.flag, before, after },
  })
  const [row] = (await service.listStaffFlags({ target_type: input.target_type, target_id: input.target_id, flag: input.flag }, { take: 1 })) as unknown as FlagRow[]
  res.json({ flag: row ? view(row) : null })
}
