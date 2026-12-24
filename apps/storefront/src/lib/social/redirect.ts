import "server-only"
import { NextRequest, NextResponse } from "next/server"

/** Absolute URL on the public origin (NEXT_PUBLIC_BASE_URL when set, else the request's own origin). */
export function publicUrl(req: NextRequest, path: string): URL {
  const configured = process.env.NEXT_PUBLIC_BASE_URL
  let origin = req.nextUrl.origin
  if (configured) {
    try {
      origin = new URL(configured).origin
    } catch {
      // keep the request origin
    }
  }
  return new URL(path, origin)
}

/** A redirect that browsers and proxies must never cache or leak through Referer (it carries codes). */
export function privateRedirect(url: URL, status: 302 | 303 = 302): NextResponse {
  const response = NextResponse.redirect(url, status)
  response.headers.set("Cache-Control", "no-store")
  response.headers.set("Referrer-Policy", "no-referrer")
  return response
}
