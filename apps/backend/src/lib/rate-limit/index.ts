import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { getRateLimitStore, logStoreFailure } from "./store"
import type { FailurePolicy, RateLimitDecision, RateLimitStore } from "./store"
import { MemoryRateLimitStore } from "./memory-store"
export type { RateLimitDecision } from "./store"

/** First-hit fixed windows, shared across workers when REDIS_URL is set. */
export class FixedWindowLimiter {
  private readonly local: RateLimitStore
  constructor(
    private readonly windowMs: number,
    private readonly max: number,
    maxKeys = 10_000,
    private readonly feature = "local",
    private readonly failurePolicy: FailurePolicy = "open",
    private readonly store?: RateLimitStore
  ) {
    this.local = new MemoryRateLimitStore(maxKeys)
  }

  async hit(key: string, now = Date.now(), weight = 1): Promise<RateLimitDecision> {
    try {
      const store = this.store ?? (process.env.REDIS_URL ? getRateLimitStore() : this.local)
      const result = await store.take(`rl:${this.feature}:${key}`, this.windowMs, this.max, weight, now)
      return { allowed: result.allowed, retryAfterMs: result.retryAfterMs }
    } catch {
      logStoreFailure(this.feature, this.failurePolicy)
      return { allowed: this.failurePolicy === "open", retryAfterMs: this.failurePolicy === "closed" ? this.windowMs : 0 }
    }
  }
}

export const TOO_MANY_REQUESTS_MESSAGE = "Too many requests. Please wait a minute and try again."

/** Sends a 429 with a Retry-After header. */
export function sendTooManyRequests(res: MedusaResponse, retryAfterMs: number, message = TOO_MANY_REQUESTS_MESSAGE) {
  res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))))
  res.status(429).json({ type: "too_many_requests", message })
}

/**
 * Middleware: every limiter whose key function returns a key must allow the
 * request. A null key skips that limiter (e.g. no known client IP).
 */
export function rateLimit(
  rules: Array<{ limiter: FixedWindowLimiter; key: (req: MedusaRequest) => string | null }>,
  message?: string
) {
  return async function rateLimitMiddleware(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
    const now = Date.now()
    for (const rule of rules) {
      const key = rule.key(req)
      if (!key) {
        continue
      }
      const decision = await rule.limiter.hit(key, now)
      if (!decision.allowed) {
        sendTooManyRequests(res, decision.retryAfterMs, message)
        return
      }
    }
    next()
  }
}
