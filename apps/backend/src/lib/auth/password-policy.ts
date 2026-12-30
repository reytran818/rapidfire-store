import { MedusaError } from "@medusajs/framework/utils"
import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { decode } from "jsonwebtoken"

/**
 * One rule for every path that SETS an emailpass password (customer and staff sign-up, reset and claim through the
 * token route). Sign-in never calls it, so an existing shorter password keeps working.
 * The answer depends only on the password and the address typed, never on whether the address is known.
 */
export const PASSWORD_MIN = 8
export const PASSWORD_MAX = 128

export function passwordProblem(password: string, email?: string | null): string | null {
  if (password.trim().length === 0 && password.length > 0) return "Use a password that is not just spaces."
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) return "Use a password that is different from your email."
  return null
}

function tokenEmail(req: MedusaRequest): string | null {
  const header = req.headers?.authorization
  if (typeof header !== "string" || !/^bearer /i.test(header)) return null
  // Only read, never trusted: the installed handler verifies and consumes the token. A wrong guess here can only
  // refuse a password that equals the claimed address.
  const payload = decode(header.slice(7).trim()) as { entity_id?: unknown } | null
  return typeof payload?.entity_id === "string" ? payload.entity_id : null
}

/**
 * The set-a-password routes, read from the DECODED path (so `%65mailpass`, `EmailPass` and `/UPDATE` count), because this
 * runs as a wildcard middleware (see passwordPolicyRoutes) and has no route params.
 */
function setsPassword(req: MedusaRequest): boolean {
  const raw = String((req as { originalUrl?: string }).originalUrl ?? req.url ?? "").split("?")[0]
  let segments: string[]
  try {
    segments = raw.split("/").filter(Boolean).map((part) => decodeURIComponent(part).toLowerCase())
  } catch {
    return false
  }
  // /auth/<actor>/<provider>/<register|update>
  return segments.length === 4 && segments[0] === "auth" && segments[2] === "emailpass" && (segments[3] === "register" || segments[3] === "update")
}

export function passwordPolicyMiddleware(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
  if (!setsPassword(req)) return next()
  const body = (req.validatedBody ?? req.body) as { password?: unknown; email?: unknown } | undefined
  if (typeof body?.password !== "string") return next()
  const typed = typeof body.email === "string" ? body.email : null
  const problem = passwordProblem(body.password, typed) ?? (() => {
    const other = tokenEmail(req)
    return other ? passwordProblem(body.password as string, other) : null
  })()
  if (problem) return next(new MedusaError(MedusaError.Types.INVALID_DATA, problem, "shopper_refusal"))
  return next()
}

/**
 * A WILDCARD matcher on purpose: Medusa runs wildcard middleware before the parameter routes, and the installed `/update`
 * route consumes its single-use reset token in `validateToken` (a parameter-route middleware registered before ours).
 * Registered per route, our refusal would arrive after the token was burned and the shopper's link would be dead.
 */
export const passwordPolicyRoutes = [
  { method: ["POST" as const], matcher: "/auth/*", middlewares: [passwordPolicyMiddleware] },
]
