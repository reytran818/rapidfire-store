import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { denialMessage } from "../../../../../lib/staff/gate"
import { roleOf } from "../../../../../lib/staff/role-lookup"
import { LEGACY_ROLE, roleCan } from "../../../../../lib/staff/roles"
import { annotateAudit } from "../../../../../lib/staff/gate"
import { actorOf, parseOrThrow, userIdOf } from "../../../../../lib/staff/http"
import { cleanNoteBody, loadTarget, NOTE_MAX_CHARS } from "../../../../../lib/staff/notes"
import { fulfilOrder, shipOrder, type ActionResult } from "../../../../../lib/staff/order-actions"
import { staffService } from "../../../../../lib/staff/service"
import { CARRIERS } from "../../../../../lib/tracking/carriers"

const MAX_ORDERS = 50

const Body = z
  .object({
    action: z.enum(["fulfil", "ship", "note"]),
    orders: z
      .array(
        z
          .object({
            order_id: z.string().trim().min(3).max(100),
            carrier: z.enum(CARRIERS).nullable().optional(),
            tracking_number: z.string().trim().max(60).nullable().optional(),
          })
          .strict()
      )
      .min(1)
      .max(MAX_ORDERS),
    note: z.string().max(NOTE_MAX_CHARS + 500).optional(),
    notify_customer: z.boolean().optional(),
  })
  .strict()

// POST /admin/staff/orders/bulk
//   { action: "fulfil" | "ship" | "note", orders: [{ order_id, carrier?, tracking_number? }], note?, notify_customer? }
// Up to 50 orders. Each order is handled on its own (one failing does not stop the rest) and reported back:
// done / skipped / failed with a plain message. Fulfil and ship run Medusa's own workflows under a per-order lock
// and respect the Cash App rule (unpaid Cash App orders cannot be fulfilled). Safe to repeat: an order with nothing
// left to do is "skipped"; imported history is always "skipped" (nothing to do). `notify_customer` means the same for
// fulfil and ship: the customer is emailed unless it is explicitly false. Permissions: the route policy needs `orders.notes`; "fulfil" and "ship" additionally need
// `orders.fulfil`, checked below, so support can bulk-add notes but not ship.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = actorOf(req)
  const input = parseOrThrow(Body, req.body)
  // The route policy needs orders.notes (enough for a bulk note); fulfilling and shipping need orders.fulfil on top.
  if (input.action !== "note") {
    const userId = userIdOf(req)
    const role = userId ? await roleOf(req.scope, userId) : LEGACY_ROLE
    if (!roleCan(role, "orders.fulfil")) {
      throw new MedusaError(MedusaError.Types.FORBIDDEN, denialMessage(role, "orders.fulfil"))
    }
  }
  const seen = new Set<string>()
  const unique = input.orders.filter((o) => (seen.has(o.order_id) ? false : (seen.add(o.order_id), true)))
  const noteBody = input.action === "note" ? cleanNoteBody(input.note ?? "") : null

  const results: ActionResult[] = []
  for (const item of unique) {
    try {
      if (input.action === "fulfil") {
        results.push(await fulfilOrder(req.scope as never, item.order_id, actor, { noNotification: input.notify_customer === false }))
      } else if (input.action === "ship") {
        results.push(
          await shipOrder(req.scope as never, item.order_id, actor, {
            tracking: { carrier: item.carrier ?? null, tracking_number: item.tracking_number ?? null },
            noNotification: input.notify_customer === false,
          })
        )
      } else {
        const order = await loadTarget(req.scope, "order", item.order_id)
        await staffService(req.scope).createStaffNotes({
          target_type: "order",
          target_id: item.order_id,
          body: noteBody as string,
          author_id: actor,
          kind: "bulk",
        })
        results.push({ order_id: item.order_id, display_id: order.display_id ?? null, status: "done", message: "Note added" })
      }
    } catch (error) {
      results.push({
        order_id: item.order_id,
        display_id: null,
        status: "failed",
        message: ((error as Error).message ?? "Failed").slice(0, 300),
      })
    }
  }
  const count = (s: ActionResult["status"]) => results.filter((r) => r.status === s).length
  annotateAudit(res, {
    action: `orders.bulk_${input.action}`,
    targetType: "order",
    summary: `${input.action}: ${count("done")} done, ${count("skipped")} skipped, ${count("failed")} failed (of ${results.length})`,
    changes: { ids: results.map((r) => r.order_id).slice(0, 50), done: count("done"), skipped: count("skipped"), failed: count("failed") },
  })
  res.json({ results, done: count("done"), skipped: count("skipped"), failed: count("failed") })
}
