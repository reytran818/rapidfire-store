import { getRateLimitStore, logStoreFailure } from "./rate-limit/store"
import { createHash } from "node:crypto"
import { isIP } from "node:net"
import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

// The shopper's IP address, as far as the server can know it.
//
// Production: Cloudflare -> nginx -> Medusa. nginx restores the real client
// address from CF-Connecting-IP and then OVERWRITES both X-Real-IP and
// X-Forwarded-For with it (deploy/nginx/medusa-proxy.conf), so a value a client
// sends in those headers never reaches Medusa. The one exception is a loopback
// caller (the storefront's server on the same box, via the /etc/hosts mapping of
// the api host): nginx passes its X-Forwarded-For through ($rf_forwarded_for),
// which carries the shopper's address. The address therefore comes from
// X-Real-IP, then the LAST X-Forwarded-For entry (the hop our own proxy
// appended; earlier entries can be forged), then the socket. Those headers are
// believed ONLY when the socket peer is loopback or private (isTrustedProxyPeer);
// from a public peer they are ignored and the socket address is used. Same last-hop
// rule as apps/storefront/src/lib/util/shopper-ip.ts.
//
// Loopback and private addresses are our own servers (the storefront's
// server-side calls such as cart completion arrive from 127.0.0.1), never a
// shopper: they are reported as unknown (null) so they are not counted as one
// client. Callers must treat null as "no IP limit applies", never as a match.

type HeaderSource = {
  headers?: Record<string, string | string[] | undefined>
  ip?: string
  socket?: { remoteAddress?: string | null } | null
}

function header(req: HeaderSource, name: string): string | undefined {
  const value = req.headers?.[name]
  return Array.isArray(value) ? value[value.length - 1] : value
}

function stripMapped(ip: string): string {
  return ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip
}

/** True for addresses that can belong to a shopper (not loopback, private, link-local or unspecified). */
export function isPublicIp(raw: string | null | undefined): boolean {
  if (!raw) {
    return false
  }
  const ip = stripMapped(raw.trim())
  const version = isIP(ip)
  if (version === 4) {
    const [a, b] = ip.split(".").map(Number)
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }
  if (version === 6) {
    const lower = ip.toLowerCase()
    return !(
      lower === "::" ||
      lower === "::1" ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("fe8") ||
      lower.startsWith("fe9") ||
      lower.startsWith("fea") ||
      lower.startsWith("feb")
    )
  }
  return false
}

/**
 * True when the immediate TCP peer is one of our own hops (loopback or private, e.g. nginx or the storefront server
 * on the same box) or unknown (no socket, as in unit tests), so forwarded headers may be believed. A public peer
 * reached Medusa directly and could have written those headers itself.
 */
export function isTrustedProxyPeer(peer: string | null | undefined): boolean {
  const value = (peer ?? "").trim()
  if (!value) {
    return true
  }
  return isIP(stripMapped(value)) !== 0 && !isPublicIp(value)
}

/** The shopper's public IP for this request, or null when it cannot be known. */
export function clientIpOf(req: HeaderSource): string | null {
  const peer = req.socket?.remoteAddress || req.ip || ""
  if (!isTrustedProxyPeer(peer)) {
    return isPublicIp(peer) ? stripMapped(peer.trim()) : null
  }
  const candidates = [
    header(req, "x-real-ip")?.trim(),
    header(req, "x-forwarded-for")
      ?.split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .pop(),
    req.socket?.remoteAddress ?? undefined,
    req.ip,
  ]
  for (const candidate of candidates) {
    if (candidate && isIP(stripMapped(candidate)) && isPublicIp(candidate)) {
      return stripMapped(candidate)
    }
  }
  return null
}

/** Stable, non-reversible-at-a-glance key for an IP (logs and ledgers never hold the address). */
export function ipDigest(ip: string): string {
  return createHash("sha256").update(`rf-client-ip:${ip}`).digest("hex").slice(0, 32)
}

// --- Checkout IP, keyed by cart --------------------------------------------
//
// completeCartWorkflow's validate hook only receives the cart, not the
// request, so a middleware on POST /store/carts/:id/complete records the
// caller's IP here, server-side and keyed by cart id (never in cart metadata,
// which the buyer can write). The hook runs in the same process right after,
// so the digest is kept for five minutes, shared via Redis when configured.

const CHECKOUT_IP_TTL_MS = 5 * 60_000
export async function rememberCheckoutIp(cartId: string, ip: string | null, now = Date.now()): Promise<void> {
  try {
    await getRateLimitStore().set(`rl:checkout-ip:${cartId}`, ip ? ipDigest(ip) : "", CHECKOUT_IP_TTL_MS, now)
  } catch {
    logStoreFailure("checkout-ip", "open")
  }
}

/** Digest recorded for this cart's completion request, or null (unknown, expired or Redis unavailable). */
export async function checkoutIpDigestFor(cartId: string, now = Date.now()): Promise<string | null> {
  try {
    return (await getRateLimitStore().get(`rl:checkout-ip:${cartId}`, now)) || null
  } catch {
    logStoreFailure("checkout-ip", "open")
    return null
  }
}

/** Middleware for POST /store/carts/:id/complete. */
export async function recordCheckoutClientIp(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  const cartId = req.params?.id
  if (cartId) {
    await rememberCheckoutIp(cartId, clientIpOf(req as unknown as HeaderSource))
  }
  next()
}
