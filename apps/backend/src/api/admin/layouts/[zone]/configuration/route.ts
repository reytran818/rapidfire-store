import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  assertMayChangeSharedViews, bodyAsksDefaultLayout, coreLayoutHandler, withSharedViewAuthorization,
} from "../../../../../lib/staff/view-ownership"

// Overrides the core widget layout route of the same path (see lib/staff/view-ownership.ts). Medusa 2.21.2 serves it
// with no feature flag, and `is_default: true` replaces the system default widget layout of the zone for every staff
// member, so that write needs admin.write (review of access audit 9), carried into the write transaction. Reading the
// layouts, saving one's own personal layout and clearing it (core clears only the caller's own) are unchanged.

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  return coreLayoutHandler("GET")(req, res)
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!bodyAsksDefaultLayout(req)) return coreLayoutHandler("POST")(req, res)
  await assertMayChangeSharedViews(req)
  return withSharedViewAuthorization(() => coreLayoutHandler("POST")(req, res))
}

export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  return coreLayoutHandler("DELETE")(req, res)
}
