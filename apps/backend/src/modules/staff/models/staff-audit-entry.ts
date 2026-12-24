import { model } from "@medusajs/framework/utils"

// Append-only staff activity log. The database refuses UPDATE and DELETE (trigger in the second migration;
// DELETE only inside the retention script's transaction). Never holds request bodies, only ids, status words,
// amounts and short before/after summaries chosen by lib/staff/audit-summary.ts. `ip_digest` is a keyed hash.
const StaffAuditEntry = model
  .define("staff_audit_entry", {
    id: model.id({ prefix: "stfaud" }).primaryKey(),
    actor_id: model.text().nullable(),
    actor_role: model.text().nullable(),
    // Dotted action name, for example "cashapp.mark_paid", "orders.fulfillments.create", "staff.role_changed".
    action: model.text(),
    // ok | failed | denied
    outcome: model.text().default("ok"),
    source: model.text().default("middleware"),
    method: model.text().nullable(),
    path: model.text().nullable(),
    status_code: model.number().nullable(),
    target_type: model.text().nullable(),
    target_id: model.text().nullable(),
    summary: model.text().nullable(),
    // { before?, after?, fields? } small and already sanitised
    changes: model.json().nullable(),
    // Major units; set for money actions so the activity page can filter and the alert threshold can read it.
    amount: model.bigNumber().nullable(),
    ip_digest: model.text().nullable(),
  })
  .indexes([
    { on: ["created_at"] },
    { on: ["actor_id", "created_at"] },
    { on: ["action", "created_at"] },
    { on: ["target_type", "target_id"] },
    { on: ["ip_digest", "action", "created_at"] },
  ])

export default StaffAuditEntry
