// Per-IP rate limits. Two budgets:
//  - every search / suggest request (generous: type-ahead is chatty);
//  - model calls (tight: they cost money), plus a global model budget so a
//    botnet of fresh IPs cannot run up the bill.
// Over the request budget the route answers 429; over a model budget the
// search silently uses the rule parser.

import { logStoreFailure, type RateLimitStore } from "../rate-limit/store"
import { MemoryRateLimitStore } from "../rate-limit/memory-store"
import { createHash } from "node:crypto"

export type Limits = {
  search_per_minute: number
  suggest_per_minute: number
  ai_per_minute_per_ip: number
  ai_per_minute_global: number
}

function intFromEnv(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function loadLimits(env: NodeJS.ProcessEnv = process.env): Limits {
  return {
    search_per_minute: intFromEnv(env.SMART_SEARCH_RATE_PER_MINUTE, 120),
    suggest_per_minute: intFromEnv(env.SMART_SEARCH_SUGGEST_PER_MINUTE, 300),
    ai_per_minute_per_ip: intFromEnv(env.SMART_SEARCH_AI_PER_MINUTE, 12),
    ai_per_minute_global: intFromEnv(env.SMART_SEARCH_AI_GLOBAL_PER_MINUTE, 60),
  }
}

/**
 * Loopback traffic with no shopper address shares ONE bucket per limit, so it needs more
 * room than a single shopper, but never an unlimited one. Model calls stay below the
 * global per-minute budget (3 x 12 = 36 of 60 by default).
 */
export const LOOPBACK_REQUEST_MULTIPLIER = 10
export const LOOPBACK_AI_MULTIPLIER = 3

/** The limits that apply to one caller (shared loopback traffic gets scaled per-IP budgets). */
export function limitsFor(limits: Limits, attributed: boolean): Limits {
  if (attributed) {
    return limits
  }
  return {
    ...limits,
    search_per_minute: limits.search_per_minute * LOOPBACK_REQUEST_MULTIPLIER,
    suggest_per_minute: limits.suggest_per_minute * LOOPBACK_REQUEST_MULTIPLIER,
    ai_per_minute_per_ip: Math.min(limits.ai_per_minute_per_ip * LOOPBACK_AI_MULTIPLIER, limits.ai_per_minute_global),
  }
}

export type RateDecision = { allowed: boolean; count: number; retry_after_sec: number }

// Shadow every model attempt, including healthy Redis admission. A failure or recovery
// cannot grant a fresh budget. Separate global state cannot be evicted by caller churn.
const modelShadows = new WeakMap<RateLimitStore, { callers: MemoryRateLimitStore; global: MemoryRateLimitStore }>()

export async function hit(
  store: RateLimitStore,
  bucket: string,
  id: string,
  limit: number,
  windowSec = 60
): Promise<RateDecision> {
  const now = Date.now()
  const slot = Math.floor(now / (windowSec * 1000))
  const digest = createHash("sha256").update(id).digest("hex")
  const key = `rl:smart-search-${bucket}:${digest}:${slot}`
  const retry = Math.max(1, windowSec - (Math.floor(now / 1000) % windowSec))
  let local: RateDecision | undefined
  if (bucket === "ai-ip" || bucket === "ai-all") {
    let shadow = modelShadows.get(store)
    if (!shadow) {
      shadow = { callers: new MemoryRateLimitStore(20_000, "deny"), global: new MemoryRateLimitStore(2, "deny") }
      modelShadows.set(store, shadow)
    }
    const result = await (bucket === "ai-all" ? shadow.global : shadow.callers).take(key, retry * 1000, limit, 1, now)
    local = { allowed: result.allowed, count: result.count, retry_after_sec: retry }
    if (!local.allowed) return local
  }
  try {
    const result = await store.take(key, windowSec * 1000, limit, 1)
    const count = result.count
    return {
      allowed: result.allowed,
      count,
      retry_after_sec: Math.max(1, windowSec - (Math.floor(Date.now() / 1000) % windowSec)),
    }
  } catch {
    // Search stays available; paid admission retains both bounded local budgets.
    logStoreFailure(`smart-search-${bucket}`, local ? "bounded-local" : "open")
    return local ?? { allowed: true, count: 0, retry_after_sec: 0 }
  }
}

/** Both model budgets; counts against the global one only when the IP budget allows. */
export async function allowModelCall(store: RateLimitStore, ip: string, limits: Limits): Promise<boolean> {
  const perIp = await hit(store, "ai-ip", ip, limits.ai_per_minute_per_ip)
  if (!perIp.allowed) {
    return false
  }
  const global = await hit(store, "ai-all", "all", limits.ai_per_minute_global)
  return global.allowed
}
