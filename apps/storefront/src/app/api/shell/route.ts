import { cookies } from "next/headers"
import { NextRequest, NextResponse } from "next/server"

import { listCartOptions, readCartOrMissing } from "@lib/data/cart"
import { variantStockOf } from "@lib/data/bag-stock"
import { getAuthHeaders } from "@lib/data/cookies"
import { retrieveCustomer } from "@lib/data/customer"
import type { ShellPayload } from "@lib/context/shell-types"

// GET /api/shell?cc=us
//
// Everything personal that the catalog shell used to read on the server, so the catalog HTML itself can be one
// shared copy at the edge: whether this browser is signed in, its bag, the shipping options the free-shipping
// nudge needs and the units left for the variants in the bag. Read from the shopper's httpOnly cookies here and
// never cached (`private, no-store`); a browser with neither a sign-in nor a bag costs no backend call.
export const dynamic = "force-dynamic"

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" }
const EMPTY: ShellPayload = { signedIn: false, cart: null, shippingOptions: [], stock: {}, customerHasCart: false }

export async function GET(request: NextRequest) {
  const cc = (request.nextUrl.searchParams.get("cc") ?? "us").toLowerCase()
  const jar = await cookies()
  // The cache id tags this browser's cart reads (see lib/data/cookies.ts). It used to be set by the middleware on the
  // first page view, which would put a Set-Cookie on cacheable catalog HTML; it is set here instead.
  if (!jar.get("_medusa_cache_id")) {
    jar.set("_medusa_cache_id", crypto.randomUUID(), { maxAge: 60 * 60 * 24 })
  }

  const auth = await getAuthHeaders()
  const friendReceipt = !!jar.get("_rf_friend")?.value
  const hasToken = "authorization" in auth
  const hasCart = !!jar.get("_medusa_cart_id")?.value
  if (!hasToken && !hasCart) return NextResponse.json({ ...EMPTY, friendReceipt }, { headers })
  if (!/^[a-z]{2}$/.test(cc)) return NextResponse.json({ error: "Invalid country" }, { status: 400, headers })

  try {
    // `readCartOrMissing` is null only for a confirmed missing cart (no cookie, or a 404); a failed read throws and the
    // whole answer is a 503, so the bag keeps its cart and keeps retrying instead of taking the failure for a removal.
    // A cart that is an order already is no cart either: what is added next starts a new one (`getOrSetCart`).
    const [customer, read] = await Promise.all([hasToken ? retrieveCustomer() : null, hasCart ? readCartOrMissing() : null])
    const cart = read?.completed_at ? null : read
    let shippingOptions: ShellPayload["shippingOptions"] = []
    const stock: Record<string, number | null> = {}
    if (cart) {
      const productIds = (cart.items ?? []).flatMap((l) => (l.product_id ? [l.product_id] : []))
      const [options, units] = await Promise.all([
        listCartOptions().then((r) => r.shipping_options).catch(() => []),
        variantStockOf(cc, productIds).catch(() => ({}) as Record<string, number | null>),
      ])
      shippingOptions = options
      // Units left per variant, read for the products in the bag only (not a crawl of the whole catalog).
      for (const line of cart.items ?? []) if (line.variant_id && line.variant_id in units) stock[line.variant_id] = units[line.variant_id]
    }
    const payload: ShellPayload = {
      signedIn: !!customer,
      friendReceipt,
      cart: cart ?? null,
      shippingOptions,
      stock,
      customerHasCart: !!cart?.customer_id,
    }
    return NextResponse.json(payload, { headers })
  } catch {
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers })
  }
}
