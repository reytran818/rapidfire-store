import { NextResponse } from "next/server"

import { getAuthHeaders } from "@lib/data/cookies"
import { buyAgainForRequest, forYouForRequest } from "@lib/data/personalization-server"
import type { RailsPayload } from "@lib/context/shell-types"

// GET /api/shell/rails
//
// A signed-in customer's "Buy again" and "For you" rails (home page and bag). The sign-in token is an httpOnly cookie
// the browser cannot send to the backend itself, so this handler reads it and calls the existing no-store backend
// endpoints. Guests get empty rails without a backend call. Never cached.
export const dynamic = "force-dynamic"

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" }
const EMPTY: RailsPayload = { buyAgain: { items: [], recent_orders: [] }, forYou: null }

export async function GET() {
  const auth = await getAuthHeaders()
  if (!("authorization" in auth)) return NextResponse.json(EMPTY, { headers })
  try {
    const [buyAgain, forYou] = await Promise.all([buyAgainForRequest(), forYouForRequest()])
    return NextResponse.json({ buyAgain, forYou } satisfies RailsPayload, { headers })
  } catch {
    return NextResponse.json(EMPTY, { headers })
  }
}
