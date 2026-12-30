import { LOCK_LEASE_SECONDS, withMailLock } from "../data-requests/writer-guard"
import { createHash } from "node:crypto"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { emailSwitchedOff } from "../shop-settings/email-switches"
import { erasureBlocksEmail, suppressionHash } from "./suppression-hash"
import type { RenderedEmail } from "../../modules/email/templates/layout"
import {
  EMAIL_CHANNEL,
  type EmailRuntimeConfig,
  isRecipientAllowed,
  loadEmailRuntimeConfig,
} from "./config"

export type ResolverContainer = { resolve: (key: string) => unknown }

type LoggerLike = {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export type SendEmailInput = {
  to: string
  /** Template id, stored on the notification row. */
  template: string
  rendered: RenderedEmail
  /**
   * Stable per logical email (template + resource). The notification module refuses to send
   * a second email with a key that already succeeded, which makes event retries safe.
   */
  idempotencyKey: string
  trigger: string
  resource?: { type: string; id: string }
  /** Server-only notification data for replaying an explicit tracking resend. */
  trackingResend?: { fulfillmentId: string; trackingNumber: string }
}

export type SendResult =
  | { status: "sent" }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string }

/** Short, stable, non-reversible digest for idempotency keys and logs (no PII, no tokens). */
export function digest(value: string, length = 16): string {
  return createHash("sha256").update(value).digest("hex").slice(0, length)
}

function loggerOf(container: ResolverContainer): LoggerLike {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as LoggerLike
  } catch {
    return console
  }
}

/** Runs an event handler body; any error is logged and swallowed. */
export async function guarded(
  container: ResolverContainer,
  name: string,
  body: () => Promise<void>
): Promise<void> {
  try {
    await body()
  } catch (error) {
    loggerOf(container).error(`[email] FAILED handler=${name}: ${(error as Error)?.message ?? String(error)}`)
  }
}

/** Suffix put on the idempotency key of a failed notification once a new attempt replaces it. */
export const SUPERSEDED_MARKER = ":superseded:"

type NotificationRows = {
  listNotifications?: (
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ) => Promise<Array<{ id: string }>>
  updateNotifications?: (data: Record<string, unknown>) => Promise<unknown>
}

/**
 * Medusa's notification module re-sends a FAILED idempotency key but then fails to update the row (it looks the
 * row up by a freshly generated id): the email goes out, the call throws, and the row stays "failure", so the
 * next replay sends it again. To make a retry real, a failed row is first moved off its key (it stays in the log
 * as history, marked superseded) and the new attempt creates a normal row. Never throws.
 */
async function supersedeFailedAttempt(notifications: NotificationRows, key: string): Promise<void> {
  try {
    if (typeof notifications.listNotifications !== "function" || typeof notifications.updateNotifications !== "function") {
      return
    }
    const failed = await notifications.listNotifications({ idempotency_key: key, status: "failure" }, { select: ["id"], take: 5 })
    for (const row of failed) {
      await notifications.updateNotifications({ id: row.id, idempotency_key: `${key}${SUPERSEDED_MARKER}${row.id}` })
    }
  } catch {
    // Falls back to Medusa's own behaviour.
  }
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Sends one email through the notification module. NEVER throws: a failed email must not
 * break the event or workflow that triggered it. Failures are logged on one greppable line
 * ("[email] FAILED ...") and recorded by the module with status "failure"; the same event
 * replayed later retries them because the module re-sends failed idempotency keys.
 *
 * The recipient address is never logged.
 */
export async function sendEmail(
  container: ResolverContainer,
  input: SendEmailInput,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<SendResult> {
  const logger = loggerOf(container)
  const ref = `template=${input.template} trigger=${input.trigger} resource=${input.resource?.id ?? "-"} key=${digest(input.idempotencyKey, 12)}`

  try {
    if (config.provider === "none") {
      logger.info(`[email] skipped (EMAIL_PROVIDER=none) ${ref}`)
      return { status: "skipped", reason: "EMAIL_PROVIDER=none" }
    }
    if (emailSwitchedOff(input.template)) {
      logger.info(`[email] skipped (switched off in Shop settings) ${ref}`)
      return { status: "skipped", reason: "switched off" }
    }
    // Lower-cased so the per-recipient limits (throttle.ts) count one address once.
    const to = input.to?.trim().toLowerCase()
    if (!to || !EMAIL_SHAPE.test(to)) {
      logger.warn(`[email] skipped (no valid recipient) ${ref}`)
      return { status: "skipped", reason: "no valid recipient" }
    }
    if (!isRecipientAllowed(to, config)) {
      logger.info(`[email] skipped (recipient not on EMAIL_DEV_ALLOWLIST outside production) ${ref}`)
      return { status: "skipped", reason: "not on EMAIL_DEV_ALLOWLIST" }
    }

    const locking = container.resolve(Modules.LOCKING) as { execute<T>(key: string, job: () => Promise<T>, options: { timeout: number; expire: number }): Promise<T> }
    return await withMailLock(container, to, () => locking.execute(`email-data:${suppressionHash(to)}`, async (): Promise<SendResult> => {
      if (await erasureBlocksEmail(container, to)) {
        logger.info(`[email] skipped (data request suppression) ${ref}`)
        return { status: "skipped", reason: "data request suppression" }
      }
      const notifications = container.resolve(Modules.NOTIFICATION) as NotificationRows & {
        createNotifications: (data: Record<string, unknown>) => Promise<unknown>
      }
      await supersedeFailedAttempt(notifications, input.idempotencyKey)
      // `data` is stored on the notification row (and printed by the local provider). It holds
      // the subject and optional server-only tracking replay context; the plain-text body is
      // added for the local provider. The rendered content itself is not persisted.
      const result = await notifications.createNotifications({
        to,
        channel: EMAIL_CHANNEL,
        template: input.template,
        data: {
          subject: input.rendered.subject,
          ...(input.trackingResend ? { tracking_resend: input.trackingResend } : {}),
          ...(config.provider === "local"
            ? { text: input.rendered.text, ...(input.rendered.headers ? { headers: input.rendered.headers } : {}) }
            : {}),
        },
        content: {
          subject: input.rendered.subject,
          html: input.rendered.html,
          text: input.rendered.text,
          // RFC 8058 List-Unsubscribe headers on marketing mail (the Resend provider forwards them).
          // Part of `content`, which is not stored, so the signed unsubscribe link is not kept in the database.
          ...(input.rendered.headers ? { headers: input.rendered.headers } : {}),
        },
        trigger_type: input.trigger,
        resource_type: input.resource?.type,
        resource_id: input.resource?.id,
        idempotency_key: input.idempotencyKey,
      })

      // The module returns no row when this idempotency key already succeeded.
      if (!result || (Array.isArray(result) && result.length === 0)) {
        logger.info(`[email] not re-sent (idempotency key already used) ${ref}`)
        return { status: "skipped", reason: "duplicate" }
      }
      logger.info(`[email] ${config.provider === "local" ? "logged (local provider)" : "sent"} ${ref}`)
      return { status: "sent" }
    }, { timeout: 10, expire: LOCK_LEASE_SECONDS }))
  } catch (error) {
    const reason = (error as Error)?.message ?? String(error)
    // Two handlers racing on one key (an event replayed while the first is still sending):
    // the database's unique index on idempotency_key lets exactly one create the row. The
    // loser is a duplicate, not a failure.
    if (/idempotency_key/i.test(reason) && /already/i.test(reason)) {
      logger.info(`[email] not re-sent (idempotency key claimed by a concurrent send) ${ref}`)
      return { status: "skipped", reason: "duplicate" }
    }
    logger.error(`[email] FAILED ${ref}: ${reason.slice(0, 300)}`)
    return { status: "failed", reason }
  }
}
