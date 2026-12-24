import { createHash } from "node:crypto"
import { isIP } from "node:net"
import type { MedusaNextFunction, MedusaRequest, MedusaResponse, MiddlewareRoute } from "@medusajs/framework/http"
import { clientIpOf } from "../client-ip"
import { FixedWindowLimiter, rateLimit, sendTooManyRequests } from "../rate-limit"

// Middleware entries for the tracking routes (spread into src/api/middlewares.ts).
//
// Limits (Medusa sits behind nginx, which also limits /store/ at 20 r/s). The client IP is the shopper's
// address: the storefront's /api/vt proxy forwards it in x-forwarded-for from a loopback caller, and
// clientIpOf takes it from there, so going through the proxy is no way round the limits (a client cannot
// set that header: nginx overwrites it, and a non-loopback peer's headers are ignored). IPv6 is keyed by
// its /64, because one subscriber owns a whole /64 of addresses.
//   ingest  12 batches / minute / IP (/64), 15 / minute / visitor id (a batch holds up to 25 events)
//           1,500 events / minute and 30,000 events / day per IP, 6,000 events / minute for everyone
//   link     6 requests / minute / IP
//   location 6 requests / minute / IP (unknown IPs share one bucket)
// A request with no usable shopper IP shares ONE bucket with 10x the batch limit and the same global cap.

export const INGEST_PER_IP = 12
export const INGEST_PER_VISITOR = 15
export const UNKNOWN_IP_MULTIPLIER = 10
export const EVENTS_PER_IP_PER_MINUTE = 1_500
export const EVENTS_PER_IP_PER_DAY = 30_000
export const EVENTS_GLOBAL_PER_MINUTE = 6_000

/** Counts weighted hits (events) in a fixed window. */
export class WeightedWindow extends FixedWindowLimiter {
  take(key: string, weight: number, now = Date.now()) {
    return this.hit(key, now, weight)
  }
}

/** The first four groups of an IPv6 address (its /64), expanded. IPv4 is returned unchanged. */
export function rateAddress(ip: string): string {
  if (isIP(ip) !== 6) return ip
  const [left, right = ""] = ip.toLowerCase().split("::")
  const l = left ? left.split(":") : []
  const r = right ? right.split(":") : []
  const groups = ip.includes("::") ? [...l, ...Array(Math.max(0, 8 - l.length - r.length)).fill("0"), ...r] : l
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")
}

export const ingestPerIp = new FixedWindowLimiter(60_000, INGEST_PER_IP, 10_000, "visitor-ingest-ip")
export const ingestPerUnknownIp = new FixedWindowLimiter(60_000, INGEST_PER_IP * UNKNOWN_IP_MULTIPLIER, 10_000, "visitor-ingest-unknown")
export const ingestPerVisitor = new FixedWindowLimiter(60_000, INGEST_PER_VISITOR, 10_000, "visitor-ingest-id")
export const linkPerIp = new FixedWindowLimiter(60_000, 6, 10_000, "visitor-link")
export const locationPerIp = new FixedWindowLimiter(60_000, 6, 10_000, "visitor-location")
export const eventsPerIpMinute = new WeightedWindow(60_000, EVENTS_PER_IP_PER_MINUTE, 20_000, "visitor-events-minute")
export const eventsPerIpDay = new WeightedWindow(86_400_000, EVENTS_PER_IP_PER_DAY, 20_000, "visitor-events-day")
export const eventsGlobalMinute = new WeightedWindow(60_000, EVENTS_GLOBAL_PER_MINUTE, 4, "visitor-events-global")

const digest = (value: string) => createHash("sha256").update(`rf-visitor-rate:${value}`).digest("hex").slice(0, 32)

export function ingestIpKey(req: Parameters<typeof clientIpOf>[0]): { kind: "ip" | "unknown"; key: string } {
  const ip = clientIpOf(req)
  return ip ? { kind: "ip", key: `ip:${digest(rateAddress(ip))}` } : { kind: "unknown", key: "unknown" }
}

const visitorKey = (req: { body?: unknown }): string | null => {
  const vid = (req.body as { vid?: unknown } | undefined)?.vid
  return typeof vid === "string" && /^[a-f0-9]{32}$/.test(vid) ? `vid:${vid}` : null
}

const batchRateLimit = rateLimit([
  { limiter: ingestPerIp, key: (req) => (ingestIpKey(req as never).kind === "ip" ? ingestIpKey(req as never).key : null) },
  { limiter: ingestPerUnknownIp, key: (req) => (ingestIpKey(req as never).kind === "unknown" ? "unknown" : null) },
  { limiter: ingestPerVisitor, key: (req) => visitorKey(req) },
])

/** Events per minute and per day per IP, and a global events-per-minute cap (counted by the batch's size). */
export async function eventBudget(req: MedusaRequest, res: MedusaResponse, now = Date.now()): Promise<boolean> {
  const events = (req.body as { events?: unknown } | undefined)?.events
  const weight = Array.isArray(events) ? Math.min(events.length, 25) : 1
  const who = ingestIpKey(req as never)
  const checks = await Promise.all([
    eventsGlobalMinute.take("global", weight, now),
    eventsPerIpMinute.take(`m:${who.key}`, weight, now),
    eventsPerIpDay.take(`d:${who.key}`, weight, now),
  ])
  const blocked = checks.find((c) => !c.allowed)
  if (blocked) {
    sendTooManyRequests(res, blocked.retryAfterMs)
    return false
  }
  return true
}

export async function ingestRateLimit(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  let passed = false
  await batchRateLimit(req, res, () => {
    passed = true
  })
  if (passed && await eventBudget(req, res)) next()
}

export const linkRateLimit = rateLimit([
  { limiter: linkPerIp, key: (req) => (ingestIpKey(req as never).kind === "ip" ? ingestIpKey(req as never).key : null) },
])

export const locationRateLimit = rateLimit([
  { limiter: locationPerIp, key: (req) => ingestIpKey(req as never).key },
])

export const visitorTrackingRoutes: MiddlewareRoute[] = [
  {
    method: ["POST"],
    matcher: "/store/visitor-events",
    // sendBeacon bodies are small: refuse anything bigger before it is parsed.
    bodyParser: { sizeLimit: "20kb" },
    middlewares: [ingestRateLimit],
  },
  {
    method: ["POST"],
    matcher: "/store/visitor-events/link",
    bodyParser: { sizeLimit: "2kb" },
    middlewares: [linkRateLimit],
  },
  {
    method: ["POST"],
    matcher: "/store/visitor-events/location",
    bodyParser: { sizeLimit: "2kb" },
    middlewares: [locationRateLimit],
  },
]
