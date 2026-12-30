import { NextRequest, NextResponse } from "next/server"

import { getCartId } from "@lib/data/cookies"
import { readCartTip } from "@lib/data/cart-tip-server"

// GET /api/cart-tip?cartId=...: the cart tip for this browser's own cart. A route handler, not a server action: Next runs
// server actions one after another, so a slow tip read would queue in front of the cart writes. `private, no-store`.
export const dynamic = "force-dynamic"

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" }

export async function GET(request: NextRequest) {
  const asked = request.nextUrl.searchParams.get("cartId") ?? ""
  const cartId = await getCartId()
  // Only the cart in this browser's own cookie is asked about.
  if (!cartId || asked !== cartId) return NextResponse.json({ tip: null, reach_cents: null }, { headers })
  return NextResponse.json(await readCartTip(cartId), { headers })
}
