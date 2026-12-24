import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { passwordResetAdmission } from "./account-emails"
import { findSuppression, lifecycleService } from "./preferences"
import { resolveTokenSecret, verifyToken } from "./tokens"
import { authenticate } from "@medusajs/framework/http"
import { clientIpOf, ipDigest } from "../client-ip"
import { digest } from "./send"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"

// Public lifecycle-email routes (publishable key only, no login): unsubscribe, confirm, cart restore, and the
// preference change. Shared via Redis when configured; see rate-limit/README.md for failure policies.
// The storefront calls from its server with the shopper's IP forwarded (client-ip.ts); a caller with no usable
// IP is not limited here (nginx still is).
const ipKey = (prefix: string) => (req: unknown) => {
  const ip = clientIpOf(req as never)
  return ip ? `${prefix}:${ipDigest(ip)}` : null
}

const unsubscribePerIp = new FixedWindowLimiter(10 * 60_000, 60, 10_000, "email-unsubscribe-lookup")
const confirmPerIp = new FixedWindowLimiter(10 * 60_000, 30, 10_000, "email-confirm")
const restorePerIp = new FixedWindowLimiter(10 * 60_000, 60, 10_000, "cart-restore")
const preferencesPerIp = new FixedWindowLimiter(10 * 60_000, 30, 10_000, "email-preferences")
// Back-in-stock requests: a guest's request sends a confirmation email, so an outage closes the route (fail closed).
const stockAlertRequestPerIp = new FixedWindowLimiter(10 * 60_000, 20, 10_000, "stock-alert-request", "closed")
const stockAlertConfirmPerIp = new FixedWindowLimiter(10 * 60_000, 30, 10_000, "stock-alert-confirm")

// A one-click unsubscribe is POSTed by the recipient's mail provider (RFC 8058), from a shared pool of addresses,
// through the storefront. It must never be refused because of the caller's IP: the POST is limited per signed token
// instead (a valid token names one address). The page lookup (GET) stays per IP.
const unsubscribePerToken = new FixedWindowLimiter(10 * 60_000, 20, 10_000, "email-unsubscribe-replay", "closed")
const tokenKey = (req: unknown) => {
  const token = (req as { body?: { token?: unknown } }).body?.token
  return typeof token === "string" && token.length >= 20 ? `unsub-token:${digest(token, 24)}` : null
}

const replayAdmission = rateLimit([{ limiter: unsubscribePerToken, key: tokenKey }])

/** Durable suppression distinguishes a first valid request from replay, across workers and restarts. */
async function unsubscribeAdmission(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const token = (req.body as { token?: unknown } | undefined)?.token
  if (typeof token === "string" && token.startsWith("v1.") && token.length <= 600) {
    const checked = verifyToken(token, "unsub", resolveTokenSecret())
    if (checked.ok) {
      const svc = lifecycleService(req.scope)
      const [pref] = await svc.listEmailPreferences({ id: checked.payload.i }, { take: 1 })
      if (pref && !(await findSuppression(svc, pref.email))) {
        // The handler validates again and persists suppression before answering success.
        // Redis admission must never prevent a valid address from leaving marketing.
        next()
        return
      }
    }
  }
  await replayAdmission(req, res, next)
}

export const emailLifecycleRoutes = [
  {
    method: ["POST" as const],
    matcher: "/auth/:actor_type/:auth_provider/reset-password",
    middlewares: [passwordResetAdmission],
  },
  {
    method: ["GET" as const],
    matcher: "/store/email/unsubscribe",
    middlewares: [rateLimit([{ limiter: unsubscribePerIp, key: ipKey("email-unsub") }])],
  },
  {
    method: ["POST" as const],
    matcher: "/store/email/unsubscribe",
    middlewares: [unsubscribeAdmission],
  },
  {
    method: ["POST" as const],
    matcher: "/store/email/confirm",
    middlewares: [rateLimit([{ limiter: confirmPerIp, key: ipKey("email-confirm") }])],
  },
  {
    method: ["POST" as const],
    matcher: "/store/cart-recovery/restore",
    // Signed-in customers are identified (an account's cart is restored only for that account); anonymous callers pass.
    middlewares: [
      authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true }),
      rateLimit([{ limiter: restorePerIp, key: ipKey("cart-restore") }]),
    ],
  },
  {
    method: ["POST" as const],
    matcher: "/store/customers/me/email-preferences",
    middlewares: [rateLimit([{ limiter: preferencesPerIp, key: ipKey("email-prefs") }])],
  },
  {
    method: ["POST" as const],
    matcher: "/store/stock-alerts",
    // Signed-in customers are identified (their account email is used); guests pass with an address in the body.
    middlewares: [
      authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true }),
      rateLimit([{ limiter: stockAlertRequestPerIp, key: ipKey("stock-alert-request") }]),
    ],
  },
  {
    method: ["POST" as const],
    matcher: "/store/stock-alerts/confirm",
    middlewares: [rateLimit([{ limiter: stockAlertConfirmPerIp, key: ipKey("stock-alert-confirm") }])],
  },
]
