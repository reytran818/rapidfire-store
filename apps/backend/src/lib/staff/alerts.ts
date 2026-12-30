import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { stored } from "../shop-settings/snapshot"
import { loadEmailRuntimeConfig, type EmailRuntimeConfig } from "../email/config"
import { recipientsFor } from "../email/recipients"
import { digest, sendEmail, SUPERSEDED_MARKER, type ResolverContainer } from "../email/send"
import { hourBucket, overHourlyLimit } from "../email/throttle"
import {
  renderStaffSecurityAlert,
  STAFF_SECURITY_TEMPLATE,
  type StaffSecurityAlertData,
} from "./security-email"
import { ROLE_LABELS, isStaffRole } from "./roles"
import { staffService, type Scope } from "./service"

// Staff security alerts (parity T6). Email goes to STAFF_ALERT_EMAILS through the shared sendEmail (never throws).
// Throttled three ways: a stable idempotency key per kind and hour (or per entry), and a cap of
// SECURITY_ALERTS_PER_HOUR emails per recipient per hour counted from the notification table, so a flood of
// failed logins or large actions cannot become a flood of mail.

export const LOGIN_FAILED_ACTION = "auth.login_failed"
export const SECURITY_ALERTS_PER_HOUR = 6

export type AlertSettings = {
  /** Money action amount (major units) at or above which staff are emailed. 0 = never. */
  moneyThreshold: number
  /** Failed admin logins from one address within the window that trigger an alert. */
  loginFailureLimit: number
  loginFailureWindowMinutes: number
}

export function alertSettings(env: Record<string, string | undefined> = process.env): AlertSettings {
  const num = (raw: string | undefined, fallback: number) => {
    const n = Number(raw)
    return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : fallback
  }
  // The amount staff chose in Admin > Shop settings wins, but only for the real environment (tests pass their own).
  const chosen = env === process.env ? stored<number>("alerts.money_threshold") : undefined
  return {
    moneyThreshold: chosen ?? num(env.STAFF_MONEY_ALERT_THRESHOLD, 500),
    loginFailureLimit: Math.max(1, Math.round(num(env.STAFF_LOGIN_FAILURE_LIMIT, 5))),
    loginFailureWindowMinutes: Math.max(1, Math.round(num(env.STAFF_LOGIN_FAILURE_WINDOW_MINUTES, 15))),
  }
}

/** Pure: does a money action of `amount` cross the threshold? */
export function isLargeMoneyAction(amount: number | null | undefined, threshold: number): boolean {
  return typeof amount === "number" && threshold > 0 && amount >= threshold
}

export function formatAmount(amount: number): string {
  return `$${amount.toFixed(2)}`
}

/**
 * How a staff member is named in a security alert: their name, else their email, else "a staff member". Never the raw
 * id (nobody can read it) and never a failure: a lookup that does not work names nobody.
 */
export async function staffLabel(scope: Scope, userId: string | null | undefined): Promise<string> {
  if (!userId) return "a staff member"
  try {
    const query = (scope as unknown as { resolve(key: string): any }).resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({ entity: "user", fields: ["id", "first_name", "last_name", "email"], filters: { id: userId }, pagination: { take: 1 } })
    const user = data?.[0]
    if (!user || user.id !== userId) return "a staff member"
    const name = [user.first_name, user.last_name].filter((part: unknown) => typeof part === "string" && part.trim()).join(" ").trim()
    const email = typeof user.email === "string" ? user.email.trim() : ""
    return name && email ? `${name} (${email})` : name || email || "a staff member"
  } catch {
    return "a staff member"
  }
}

async function sendSecurityAlert(
  container: ResolverContainer,
  data: StaffSecurityAlertData,
  keyPart: string,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig(),
  completion?: { delivered: boolean; uncertain?: boolean; reconcileOnly?: boolean }
): Promise<number> {
  const rendered = renderStaffSecurityAlert(data, {
    storefrontUrl: config.storefrontUrl,
    complianceFooter: config.complianceFooter,
    supportEmail: config.supportEmail,
  })
  let sent = 0
  let delivered = recipientsFor(config, "security").length > 0
  for (const recipient of recipientsFor(config, "security")) {
    const idempotencyKey = `${STAFF_SECURITY_TEMPLATE}:${keyPart}:${digest(recipient, 10)}`
    if (completion) {
      const recovery = await recoverRoleNotification(container, idempotencyKey, config, false)
      if (recovery === "delivered") continue
      if (recovery === "uncertain") {
        delivered = false
        completion.uncertain = true
        try {
          (container.resolve(ContainerRegistrationKeys.LOGGER) as { warn(message: string): void }).warn(`[staff] ROLE GRANT ALERT NEEDS RECONCILIATION request=${keyPart}`)
        } catch { /* The durable request remains available without a logger. */ }
        continue
      }
    }
    const limited = await overHourlyLimit(container, {
      to: recipient,
      templates: [STAFF_SECURITY_TEMPLATE],
      limit: SECURITY_ALERTS_PER_HOUR,
    })
    if (limited.over) {
      delivered = false
      continue
    }
    if (completion) {
      // Quota lookup may wait too. Recheck the original attempt immediately before freeing a pending key.
      const recovery = await recoverRoleNotification(container, idempotencyKey, config, true)
      if (recovery === "delivered") continue
      if (recovery === "uncertain") {
        delivered = false
        completion.uncertain = true
        try {
          (container.resolve(ContainerRegistrationKeys.LOGGER) as { warn(message: string): void }).warn(`[staff] ROLE GRANT ALERT NEEDS RECONCILIATION request=${keyPart}`)
        } catch { /* The durable request remains available without a logger. */ }
        continue
      }
    }
    if (completion) await prepareRoleDispatch(container, idempotencyKey)
    const result = await sendEmail(
      container,
      {
        to: recipient,
        template: STAFF_SECURITY_TEMPLATE,
        rendered,
        idempotencyKey,
        trigger: `staff.${data.kind}`,
      },
      config
    )
    if (result.status === "sent") {
      sent++
    } else if (result.status === "skipped" && result.reason === "duplicate" && completion) {
      // A duplicate can be another process's still-pending send, not evidence that delivery succeeded.
      try {
        const notifications = container.resolve(Modules.NOTIFICATION) as { listNotifications(filters: Record<string, unknown>, config: Record<string, unknown>): Promise<Array<{ id: string }>> }
        const [confirmed] = await notifications.listNotifications({ idempotency_key: idempotencyKey, status: "success" }, { select: ["id"], take: 1 })
        if (!confirmed) delivered = false
      } catch { delivered = false }
    } else if (result.status !== "skipped" || result.reason !== "duplicate") {
      delivered = false
    }
  }
  if (completion) completion.delivered = delivered
  return sent
}

type RoleNotification = { id: string; status: string; created_at?: Date | string }

/** Called only while deliverRoleAlert holds this grant's database ownership. */
async function recoverRoleNotification(container: ResolverContainer, key: string, config: EmailRuntimeConfig, supersede = false): Promise<"ready" | "delivered" | "uncertain"> {
  const notifications = container.resolve(Modules.NOTIFICATION) as {
    listNotifications(filters: Record<string, unknown>, config: Record<string, unknown>): Promise<RoleNotification[]>
    updateNotifications(data: Record<string, unknown>): Promise<unknown>
  }
  const [existing] = await notifications.listNotifications({ idempotency_key: key }, { select: ["id", "status", "created_at"], take: 1 })
  if (existing?.status === "success") return "delivered"
  const service = staffService(container)
  const attempt = typeof service.roleAlertAttempt === "function" ? await service.roleAlertAttempt(key) : undefined
  if (attempt?.state === "accepted") {
    // Repair Medusa bookkeeping from the committed provider receipt, without a provider call.
    if (existing) await notifications.updateNotifications({ id: existing.id, status: "success", external_id: attempt.provider_receipt })
    return "delivered"
  }
  // A success record is the notification module's confirmed provider response, including superseded attempts.
  const [accepted] = await notifications.listNotifications({ idempotency_key: { $like: `${key}${SUPERSEDED_MARKER}%` }, status: "success" }, { select: ["id"], take: 1 })
  if (accepted) return "delivered"
  const history = await notifications.listNotifications({ idempotency_key: { $like: `${key}${SUPERSEDED_MARKER}%` } }, { select: ["id", "status", "created_at"], order: { created_at: "ASC" }, take: 1 })
  if (!existing && !history.length && !attempt) return "ready"
  // Reconciliation is an at-least-once retry, never a permanent parking state. Reuse the
  // provider key so Resend can return its original receipt inside its deduplication window.
  // After that window (or with SendGrid), a duplicate security alert is possible; retaining
  // the grant forever without a confirmed send would silently lose the security signal.
  // Disabled email stays parked. A successful resend is journaled at the provider boundary.
  if (config.provider === "none") return "uncertain"
  // Keep the old row as history and free the original key. Medusa otherwise never dispatches pending keys.
  // The new notification still passes the original, stable key to the provider.
  if (supersede && existing?.status === "pending") {
    await notifications.updateNotifications({ id: existing.id, idempotency_key: `${key}${SUPERSEDED_MARKER}${existing.id}` })
  }
  return "ready"
}

const journalGuard = Symbol.for("rapidfire.staff.notification-dispatch-journal")

/** Wrap the pinned notification provider boundary, not createNotifications' later bookkeeping. */
async function prepareRoleDispatch(container: ResolverContainer, key: string): Promise<void> {
  const notifications = container.resolve(Modules.NOTIFICATION)
  const provider = Reflect.get(notifications as object, "notificationProviderService_") as {
    send(provider: unknown, notification: { idempotency_key?: string }): Promise<{ id?: string }>
  } | undefined
  const service = staffService(container)
  // Unit fixtures that replace outbound sendEmail have no provider boundary. The native service always does.
  if (!provider || typeof service.prepareRoleAlertAttempt !== "function") return
  if (!Reflect.get(provider.send, journalGuard)) {
    const send = provider.send
    const wrapped: typeof send = async function (this: NonNullable<typeof provider>, selected, notification) {
      const notificationKey = notification.idempotency_key
      if (!notificationKey || !(await service.roleAlertAttempt(notificationKey))) return send.call(this, selected, notification)
      // This commits before touching the provider. A crash now is ambiguous, never proof of non-delivery.
      await service.markRoleAlertAttempt(notificationKey, "dispatched")
      const receipt = await send.call(this, selected, notification)
      // Persist confirmed provider acceptance before Medusa can fail its notification status update.
      await service.markRoleAlertAttempt(notificationKey, "accepted", receipt.id ?? null)
      return receipt
    }
    Reflect.set(wrapped, journalGuard, true)
    provider.send = wrapped
  }
  const existing = await notificationsList(container, key)
  // Never manufacture proof of no dispatch for notifications written before this journal existed.
  if (!existing.length) await service.prepareRoleAlertAttempt(key)
  else if (!(await service.roleAlertAttempt(key))) await service.markRoleAlertAttempt(key, "dispatched")
}

async function notificationsList(container: ResolverContainer, key: string): Promise<Array<{ id: string }>> {
  const notifications = container.resolve(Modules.NOTIFICATION) as { listNotifications(filters: Record<string, unknown>, config: Record<string, unknown>): Promise<Array<{ id: string }>> }
  const original = await notifications.listNotifications({ idempotency_key: key }, { select: ["id"], take: 1 })
  const history = await notifications.listNotifications({ idempotency_key: { $like: `${key}${SUPERSEDED_MARKER}%` } }, { select: ["id"], take: 1 })
  return [...original, ...history]
}

function activityUrl(config: EmailRuntimeConfig): string {
  return `${config.backendUrl}/app/activity`
}

/** Called after a failed admin login was recorded: emails when one address crossed the limit in the window. */
export async function maybeAlertLoginFailures(
  scope: Scope,
  ipDigestValue: string | null,
  now = Date.now(),
  settings: AlertSettings = alertSettings()
): Promise<boolean> {
  if (!ipDigestValue) {
    return false
  }
  const since = new Date(now - settings.loginFailureWindowMinutes * 60_000)
  const [, count] = await staffService(scope).listAndCountStaffAuditEntries(
    { action: LOGIN_FAILED_ACTION, ip_digest: ipDigestValue, created_at: { $gte: since } },
    { take: 1 }
  )
  if (count < settings.loginFailureLimit) {
    return false
  }
  const config = loadEmailRuntimeConfig()
  const sent = await sendSecurityAlert(
    scope,
    {
      kind: "login_failures",
      title: "Repeated failed admin logins",
      detail: `${count} failed admin sign-in attempts from one address in the last ${settings.loginFailureWindowMinutes} minutes.`,
      rows: [
        ["Failed attempts", String(count)],
        ["Window", `${settings.loginFailureWindowMinutes} minutes`],
        ["Address digest", ipDigestValue.slice(0, 12)],
      ],
      adminUrl: activityUrl(config),
    },
    // one email per address per hour
    `login_failures:${hourBucket(now)}:${ipDigestValue.slice(0, 12)}`,
    config
  )
  return sent > 0
}

export async function alertRoleChange(
  scope: Scope,
  input: { actorId: string | null; targetUserId: string; from: string | null; to: string | null; entryId: string | null },
  reconcileOnly = false
): Promise<boolean | "uncertain"> {
  const label = (role: string | null) => (role && isStaffRole(role) ? ROLE_LABELS[role] : role ? role : "no role")
  const config = loadEmailRuntimeConfig()
  const completion = { delivered: false, uncertain: false, reconcileOnly }
  await sendSecurityAlert(
    scope,
    {
      kind: "role_escalation",
      title: `Staff role changed to ${label(input.to)}`,
      detail: `A staff account was given the ${label(input.to)} role.`,
      rows: [
        ["Account", await staffLabel(scope, input.targetUserId)],
        ["Changed by", await staffLabel(scope, input.actorId)],
        ["Before", label(input.from)],
        ["After", label(input.to)],
      ],
      adminUrl: activityUrl(config),
    },
    `role:${input.entryId ?? `${input.targetUserId}:${input.to}:${hourBucket()}`}`,
    config,
    completion
  )
  return completion.delivered ? true : completion.uncertain ? "uncertain" : false
}

export async function alertLargeMoney(
  scope: Scope,
  input: { actorId: string | null; action: string; amount: number; targetId: string | null; entryId: string | null; threshold: number }
): Promise<void> {
  const config = loadEmailRuntimeConfig()
  await sendSecurityAlert(
    scope,
    {
      kind: "large_money_action",
      title: `Large money action: ${formatAmount(input.amount)}`,
      detail: `${input.action} for ${formatAmount(input.amount)} (alert threshold ${formatAmount(input.threshold)}).`,
      rows: [
        ["Action", input.action],
        ["Amount", formatAmount(input.amount)],
        ["Target", input.targetId ?? "-"],
        ["Staff user", await staffLabel(scope, input.actorId)],
      ],
      adminUrl: activityUrl(config),
    },
    `money:${input.entryId ?? `${input.action}:${input.targetId}:${hourBucket()}`}`,
    config
  )
}
