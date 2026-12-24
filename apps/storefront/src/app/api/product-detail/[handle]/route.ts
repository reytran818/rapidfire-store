import { getProductDetail } from "@lib/data/product-detail"
import { NextRequest, NextResponse } from "next/server"

// GET /api/product-detail/<handle>?cc=us
//
// The product sheet's data, as plain JSON instead of a server action: server
// actions run one at a time on the client, so a tile-hover prefetch would queue
// in front of an add-to-bag. As a GET it parallelises and can be cached at the
// edge for a few seconds. It never carries anything personal: the product is
// fetched WITHOUT the customer's auth token (anonymous price context), so this
// public response can never hold a customer-specific price.
//
// A displayed price must be a charged price, so nothing may serve an old copy
// while the network works: no `stale-while-revalidate` (browsers honour it too,
// and served the sheet from their HTTP cache up to 5 minutes old), the edge
// keeps it 30 s at most (`must-revalidate`), and the service worker answers it
// network first (public/sw.js).
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ handle: string }> }
) {
  const { handle } = await context.params
  const cc = (request.nextUrl.searchParams.get("cc") ?? "us").toLowerCase()
  if (!/^[a-z]{2}$/.test(cc)) {
    return NextResponse.json({ product: null }, { status: 400 })
  }
  // A read that failed or timed out is not a missing product: 503, never stored anywhere, so a slow backend can never
  // show a published product as "not available". Only a genuine miss (no product for the handle) is the 404 below.
  let product: Awaited<ReturnType<typeof getProductDetail>>
  try {
    product = await getProductDetail(handle, cc)
  } catch {
    return NextResponse.json(
      { product: null, unavailable: true },
      {
        status: 503,
        headers: {
          "Cache-Control": "private, no-cache, no-store, max-age=0, must-revalidate",
          "Retry-After": "5",
        },
      }
    )
  }
  return NextResponse.json(
    { product },
    {
      status: product ? 200 : 404,
      headers: {
        "Cache-Control": product
          ? "public, max-age=0, s-maxage=30, must-revalidate"
          : "public, max-age=0, s-maxage=10, must-revalidate",
      },
    }
  )
}
