import { withStaffSystemEffect } from "../../modules/staff/authorization"
import { createHash } from "node:crypto"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { clientIpOf, ipDigest } from "../client-ip"
import { capChanges } from "./audit-summary"
import { staffService, type Scope } from "./service"

export type AuditInput = {
  actorId?: string | null
  actorRole?: string | null
  action: string
  outcome?: "ok" | "failed" | "denied" | "aborted"
  source?: "middleware" | "explicit" | "auth"
  method?: string | null
  path?: string | null
  statusCode?: number | null
  targetType?: string | null
  targetId?: string | null
  summary?: string | null
  changes?: Record<string, unknown> | null
  amount?: number | null
  ipDigest?: string | null
}

type HeaderSource = Parameters<typeof clientIpOf>[0]

/**
 * A stable digest of the caller's address for the log. Staff often come in over a private address (VPN, tunnel,
 * local development), so unlike the shopper helpers this falls back to the socket address: a private address
 * identifies a machine of ours, not a person.
 */
export function staffIpDigest(req: HeaderSource): string | null {
  const ip = clientIpOf(req) ?? req.socket?.remoteAddress ?? req.ip ?? null
  return ip ? ipDigest(ip) : null
}

/** Digest of an email or other identifier for the log (never the value itself). */
export function valueDigest(value: string): string {
  return createHash("sha256").update(`rf-staff-audit:${value.trim().toLowerCase()}`).digest("hex").slice(0, 24)
}

/**
 * Appends one row to the staff activity log. NEVER throws: a logging problem must not break (or block) the staff
 * action it describes; it is logged on one greppable line instead. Returns the new row id, or null on failure.
 */
export async function recordAudit(scope: Scope, input: AuditInput): Promise<string | null> {
  try {
    const row = await withStaffSystemEffect(() => staffService(scope).createStaffAuditEntries({
      actor_id: input.actorId ?? null,
      actor_role: input.actorRole ?? null,
      action: input.action.slice(0, 120),
      outcome: input.outcome ?? "ok",
      source: input.source ?? "explicit",
      method: input.method ?? null,
      path: input.path ? input.path.slice(0, 200) : null,
      status_code: input.statusCode ?? null,
      target_type: input.targetType ?? null,
      target_id: input.targetId ? input.targetId.slice(0, 100) : null,
      summary: input.summary ? input.summary.slice(0, 500) : null,
      changes: capChanges(input.changes),
      amount: input.amount ?? null,
      ip_digest: input.ipDigest ?? null,
    }))
    return (row as { id: string }).id
  } catch (error) {
    try {
      ;(scope.resolve(ContainerRegistrationKeys.LOGGER) as { error(m: string): void }).error(
        `[staff-audit] FAILED to record action=${input.action}: ${(error as Error).message?.slice(0, 200)}`
      )
    } catch {
      // no logger
    }
    return null
  }
}
