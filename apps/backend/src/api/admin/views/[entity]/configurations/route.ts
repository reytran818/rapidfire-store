import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  assertMayChangeSharedViews, bodyAsksSystemDefault, coreViewHandler, withSharedViewAuthorization,
} from "../../../../../lib/staff/view-ownership"

// Overrides the core route of the same path (see lib/staff/view-ownership.ts). The list is core, unchanged (scoped to
// the caller's own views plus system defaults). Creating a shared system default needs admin.write (audit 9), carried
// into the write transaction; creating a personal view is unchanged.

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  return coreViewHandler("list", "GET")(req, res)
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!bodyAsksSystemDefault(req)) return coreViewHandler("list", "POST")(req, res)
  await assertMayChangeSharedViews(req)
  return withSharedViewAuthorization(() => coreViewHandler("list", "POST")(req, res))
}
