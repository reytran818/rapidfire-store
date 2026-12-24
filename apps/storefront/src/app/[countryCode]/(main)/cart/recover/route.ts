import { getAuthHeaders, setCartId } from "@lib/data/cookies"
import { getRuntimeBackendUrl } from "@lib/util/backend-url"
import { getRequestShopperIp } from "@lib/util/shopper-ip"
import { NextRequest, NextResponse } from "next/server"

// The link in an abandoned-cart reminder: /us/cart/recover?t=TOKEN
// The token is signed by the backend, bound to one cart, expires, and carries no address or contents. The
// backend checks it and creates a NEW cart holding only the items (never the original cart: a cart id is a bearer
// value), returns that id, which goes into this browser's httpOnly cart cookie; the shopper
// lands on the bag. Anything wrong (expired, ordered, unknown) lands on the bag too, with a short notice.
const TOKEN = /^[A-Za-z0-9._-]{20,600}$/

// A relative Location: the redirect never depends on the Host header of the request.
const redirectTo = (path: string) =>
  new NextResponse(null, { status: 303, headers: { Location: path, "Cache-Control": "no-store" } })

export async function GET(request: NextRequest, { params }: { params: Promise<{ countryCode: string }> }) {
  const { countryCode } = await params
  const bag = (recovery?: string) => redirectTo(`/${/^[a-z]{2}$/.test(countryCode) ? countryCode : "us"}/cart${recovery ? `?recovery=${recovery}` : ""}`)
  const token = request.nextUrl.searchParams.get("t") ?? ""
  if (!TOKEN.test(token)) {
    return bag("invalid")
  }
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-publishable-api-key": process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
    // A signed-in customer is identified: a cart that belongs to an account is restored only for that account.
    ...(await getAuthHeaders()),
  }
  const ip = await getRequestShopperIp()
  if (ip) headers["x-forwarded-for"] = ip
  try {
    const response = await fetch(`${getRuntimeBackendUrl()}/store/cart-recovery/restore`, {
      method: "POST",
      headers,
      body: JSON.stringify({ token }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
    const body = (await response.json().catch(() => null)) as { ok?: boolean; cart_id?: string; reason?: string } | null
    if (response.ok && body?.ok && body.cart_id) {
      await setCartId(body.cart_id)
      return bag()
    }
    return bag(body?.reason === "completed" ? "ordered" : body?.reason === "sign_in" ? "signin" : "invalid")
  } catch {
    return bag("invalid")
  }
}
