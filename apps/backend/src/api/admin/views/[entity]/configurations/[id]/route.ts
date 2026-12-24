import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  assertMayChangeSharedViews, assertOwnViewConfiguration, coreViewHandler, touchesSharedView, withSharedViewAuthorization,
} from "../../../../../../lib/staff/view-ownership"

// Overrides the core route of the same path (see lib/staff/view-ownership.ts): ownership is read with fixed fields
// before the core handler runs, so omitting user_id from ?fields= can no longer return another person's view.
// Editing, promoting to or deleting a shared system default (no user_id, or a promoted view that still carries its
// former owner's user_id) also needs admin.write (audit 9), carried into the write transaction.

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await assertOwnViewConfiguration(req, req.params.id)
  return coreViewHandler("[id]", "GET")(req, res)
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const view = await assertOwnViewConfiguration(req, req.params.id)
  if (!touchesSharedView(req, view)) return coreViewHandler("[id]", "POST")(req, res)
  await assertMayChangeSharedViews(req)
  return withSharedViewAuthorization(() => coreViewHandler("[id]", "POST")(req, res))
}

export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  const view = await assertOwnViewConfiguration(req, req.params.id)
  if (!touchesSharedView(req, view)) return coreViewHandler("[id]", "DELETE")(req, res)
  await assertMayChangeSharedViews(req)
  return withSharedViewAuthorization(() => coreViewHandler("[id]", "DELETE")(req, res))
}
