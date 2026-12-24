// Request helpers shared by the two store routes.

import { isIP } from "node:net"
import { clientIpOf } from "../client-ip"
import { MODES, type SearchMode } from "./types"
import { MAX_QUERY_CHARS, MAX_RAW_QUERY_CHARS } from "./normalize"
import { clampLimit } from "./smart-search"

function first(value: unknown): string {
  if (Array.isArray(value)) {
    return first(value[0])
  }
  return typeof value === "string" ? value : ""
}

/**
 * `q` is what the ordinary search and the instant search have always been given: the typed text (control characters
 * become spaces), trimmed and cut to MAX_QUERY_CHARS characters, so the cut falls where it always did.
 * `typed` is the same text kept up to MAX_RAW_QUERY_CHARS: ONLY the feeling decision reads it, to refuse a feeling
 * it cannot check past the cut. Nothing else may use `typed`.
 */
export type ParsedQuery = { q: string; typed: string; limit: number; offset: number; mode: SearchMode }

export function parseSearchQuery(query: Record<string, unknown>): ParsedQuery {
  const typed = first(query.q).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, MAX_RAW_QUERY_CHARS)
  const q = typed.slice(0, MAX_QUERY_CHARS)
  const modeRaw = first(query.mode).toLowerCase()
  const mode = (MODES as readonly string[]).includes(modeRaw) ? (modeRaw as SearchMode) : "auto"
  const rawOffset = Number(first(query.offset))
  const offset = Number.isSafeInteger(rawOffset) && rawOffset >= 0 && rawOffset <= 2147483647 ? rawOffset : 0
  return { q, typed, limit: clampLimit(first(query.limit)), offset, mode }
}

export function isLoopback(ip: string): boolean {
  const v = ip.trim().toLowerCase()
  return v === "127.0.0.1" || v === "::1" || v === "::ffff:127.0.0.1" || v === "" || /^127\./.test(v.replace(/^::ffff:/, ""))
}

function stripMapped(ip: string): string {
  return ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip
}

/** The eight 16-bit groups of an IPv6 address, or null when it is not one. */
function ipv6Groups(ip: string): number[] | null {
  let addr = ip.replace(/%.*$/, "")
  if (isIP(addr) !== 6) {
    return null
  }
  const tail = addr.slice(addr.lastIndexOf(":") + 1)
  if (tail.includes(".")) {
    const p = tail.split(".").map(Number)
    addr = `${addr.slice(0, addr.lastIndexOf(":") + 1)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`
  }
  const [head, rest, extra] = addr.split("::")
  if (extra !== undefined) {
    return null
  }
  const h = head ? head.split(":") : []
  const r = rest === undefined ? [] : rest ? rest.split(":") : []
  const groups = rest === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - r.length)).fill("0"), ...r]
  return groups.length === 8 ? groups.map((g) => Number.parseInt(g, 16)) : null
}

/**
 * The key a per-IP limit counts under. IPv6 shoppers hold a whole /64 (a home or
 * mobile line is handed that much), so one person cannot dodge a limit by hopping
 * across addresses inside it. IPv4 (and IPv4-mapped IPv6) is the address itself.
 */
export function limiterKey(ip: string): string {
  const v = stripMapped(ip.trim())
  const groups = ipv6Groups(v)
  if (!groups) {
    return v.toLowerCase()
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`
}

export type Caller = {
  /** What per-IP limits count under. */
  key: string
  /** False for loopback traffic that carried no shopper address: all of it shares one budget. */
  attributed: boolean
}

export type CallerRequest = {
  ip?: string
  headers?: Record<string, string | string[] | undefined>
  socket?: { remoteAddress?: string | null } | null
}

/**
 * Who is calling. The shopper's address is trusted from X-Real-IP / X-Forwarded-For
 * ONLY when the immediate TCP peer is loopback (our own nginx or the storefront
 * server on the same box); from any other peer the headers are ignored, so a client
 * cannot pick its own limiter key. Loopback traffic without a usable address (the
 * dev browser, a server that did not forward it) falls into one shared "loopback" bucket.
 */
export function callerOf(req: CallerRequest): Caller {
  const peer = req.socket?.remoteAddress || req.ip || ""
  if (!isLoopback(peer)) {
    return { key: limiterKey(peer), attributed: true }
  }
  // clientIpOf reads headers (last X-Forwarded-For entry: nginx overwrites it, and our own
  // storefront sets it) and skips loopback / private addresses, which are never a shopper.
  const forwarded = clientIpOf({ headers: req.headers, socket: null, ip: undefined })
  return forwarded ? { key: limiterKey(forwarded), attributed: true } : { key: "loopback", attributed: false }
}
