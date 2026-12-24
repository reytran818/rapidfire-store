import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import type { ZodType } from "@medusajs/framework/zod"

/** The admin user behind a request, or null for an API-key caller. */
export function userIdOf(req: AuthenticatedMedusaRequest): string | null {
  const ctx = req.auth_context
  return ctx?.actor_type === "user" && ctx.actor_id ? ctx.actor_id : null
}

export function actorOf(req: AuthenticatedMedusaRequest): string {
  const id = req.auth_context?.actor_id
  if (!id) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Sign in to continue")
  }
  return id
}

export function parseOrThrow<T>(schema: ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, parsed.error.issues[0]?.message ?? "Invalid request")
  }
  return parsed.data
}

/** A positive integer query value inside [min, max], else the default. */
export function intParam(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

export function strParam(value: unknown, max = 100): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined
}
