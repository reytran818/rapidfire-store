import { MemoryRateLimitStore } from "./memory-store"
import { RedisRateLimitStore } from "./redis-store"

export type RateLimitDecision = { allowed: boolean; retryAfterMs: number }
export type TakeResult = RateLimitDecision & { count: number }
export type FailurePolicy = "open" | "closed"

export interface RateLimitStore {
  take(key: string, windowMs: number, max: number, weight: number, now?: number): Promise<TakeResult>
  get(key: string, now?: number): Promise<string | null>
  set(key: string, value: string, ttlMs: number, now?: number): Promise<void>
  members(key: string, windowMs: number, now?: number): Promise<string[]>
  record(key: string, member: string, windowMs: number, now?: number): Promise<void>
}

let shared: RateLimitStore | undefined
let sharedUrl: string | undefined
export function getRateLimitStore(): RateLimitStore {
  const url = process.env.REDIS_URL || undefined
  if (!shared || sharedUrl !== url) {
    sharedUrl = url
    shared = url ? new RedisRateLimitStore(url) : new MemoryRateLimitStore()
  }
  return shared
}

const lastLog = new Map<string, number>()
/** Do not log keys, URLs, IPs, tokens or exception messages. Bound noise during an outage. */
export function logStoreFailure(feature: string, policy: FailurePolicy | "bounded-local") {
  const now = Date.now()
  const logKey = `${feature}:${policy}`
  if (now - (lastLog.get(logKey) ?? -Infinity) >= 30_000) {
    lastLog.set(logKey, now)
    const behavior = policy === "bounded-local" ? policy : `fail-${policy}`
    console.warn(`[rate-limit] ${feature} store unavailable; ${behavior}`)
  }
}
