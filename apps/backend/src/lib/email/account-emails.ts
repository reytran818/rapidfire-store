import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, generateJwtToken, Modules } from "@medusajs/framework/utils"
import {
  CLAIM_TEMPLATE,
  PASSWORD_RESET_TEMPLATE,
  renderTemplate,
} from "../../modules/email/templates"
import { isStaffIdentity, lookupAccount, recordClaimInvite } from "./claim"
import { type EmailRuntimeConfig, isRecipientAllowed, loadEmailRuntimeConfig } from "./config"
import { buildResetUrl } from "./links"
import { singleLine } from "./order-view"
import { digest, guarded, type ResolverContainer, sendEmail, type SendResult } from "./send"
import { overHourlyLimit, THROTTLES } from "./throttle"
import { erasureBlocksEmail } from "./suppression-hash"

// Medusa's reset token lives for 15 minutes and works once (core-flows
// generate-reset-password-token: RESET_PASSWORD_TOKEN_TTL_SECONDS = 15 * 60, and the auth
// module deletes the token row on first use). The email copy says exactly that.
export const RESET_TOKEN_TTL_SECONDS = 15 * 60

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }

function loggerOf(container: ResolverContainer): Logger {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return console
  }
}

export type AccountLinkRequest = {
  email: string
  token: string
  actor: "customer" | "user"
  /** Force the wording. Omit to decide from the account (imported + unclaimed = claim). */
  kind?: "claim" | "reset"
  trigger: string
}

/**
 * Emails the claim / reset link. The idempotency key is derived from the token, so an event
 * retry never sends it twice, while a new reset request (a new token) always sends again.
 */
export async function sendAccountLinkEmail(
  container: ResolverContainer,
  request: AccountLinkRequest,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<SendResult & { kind: "claim" | "reset" }> {
  const staff = request.actor === "user"
  let kind: "claim" | "reset" = "reset"
  let firstName: string | null = null
  let candidate = null as Awaited<ReturnType<typeof lookupAccount>>["candidate"]

  if (!staff) {
    try {
      const account = await lookupAccount(container, request.email)
      // Customer-editable: one line, at most 60 characters (as order-view.ts does).
      firstName = singleLine(account.firstName, 60)
      candidate = account.candidate
      kind = request.kind ?? (account.unclaimedImport ? "claim" : "reset")
    } catch (error) {
      // Fall back to the plain reset wording rather than not sending.
      loggerOf(container).warn(`[email] account lookup failed, using reset wording: ${(error as Error).message}`)
      kind = request.kind ?? "reset"
    }
  }

  const template = kind === "claim" ? CLAIM_TEMPLATE : PASSWORD_RESET_TEMPLATE

  // Anyone can ask for a reset link for any address: at most a few per hour per recipient.
  const limited = await overHourlyLimit(container, {
    to: request.email,
    templates: [CLAIM_TEMPLATE, PASSWORD_RESET_TEMPLATE],
    limit: THROTTLES.accountLinkPerRecipient,
  })
  if (limited.over) {
    loggerOf(container).warn(
      `[email] throttled: ${template} not sent (recipient ${digest(request.email.toLowerCase(), 12)} already got ` +
        `${limited.count} account emails in the last hour) trigger=${request.trigger}`
    )
    return { status: "skipped", reason: "throttled", kind }
  }

  const rendered = renderTemplate(
    {
      template,
      data: {
        kind,
        audience: staff ? "staff" : "customer",
        firstName,
        resetUrl: buildResetUrl(config, { token: request.token, email: request.email, actor: request.actor }),
        expiresInMinutes: RESET_TOKEN_TTL_SECONDS / 60,
      },
    },
    { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
  )

  const result = await sendEmail(
    container,
    {
      to: request.email,
      template,
      rendered,
      idempotencyKey: `${template}:${digest(request.token, 24)}`,
      trigger: request.trigger,
      resource: { type: staff ? "user" : "customer", id: digest(request.email.toLowerCase(), 12) },
    },
    config
  )

  // Remember that a claim email went out (bulk sender skips these). Real providers only,
  // so a local dry run does not mark anybody as invited.
  if (result.status === "sent" && kind === "claim" && candidate && config.provider !== "local") {
    try {
      await recordClaimInvite(container, candidate)
    } catch (error) {
      loggerOf(container).warn(`[email] could not record the claim invite: ${(error as Error).message}`)
    }
  }
  return { ...result, kind }
}

/**
 * Creates a reset token the way generateResetPasswordTokenWorkflow does, but WITHOUT emitting
 * the auth.password_reset event. The bulk sender uses it so each email is sent exactly once,
 * by the script, at the script's pace (the subscriber would otherwise send them all at once).
 */
export async function issueResetToken(
  container: ResolverContainer,
  email: string,
  actorType: "customer" | "user" = "customer"
): Promise<string> {
  const auth = container.resolve(Modules.AUTH) as {
    createPasswordResetToken: (data: {
      provider: string
      entity_id: string
      ttl_seconds: number
    }) => Promise<{ jti: string }>
  }
  const configModule = container.resolve(ContainerRegistrationKeys.CONFIG_MODULE) as {
    projectConfig: { http: { jwtSecret?: string; jwtOptions?: Record<string, unknown> } }
  }
  const http = configModule.projectConfig.http
  const { jti } = await auth.createPasswordResetToken({
    provider: "emailpass",
    entity_id: email,
    ttl_seconds: RESET_TOKEN_TTL_SECONDS,
  })
  return generateJwtToken(
    { entity_id: email, provider: "emailpass", actor_type: actorType, purpose: "reset" },
    {
      secret: http.jwtSecret as string,
      expiresIn: `${RESET_TOKEN_TTL_SECONDS}s`,
      jwtOptions: { ...(http.jwtOptions ?? {}), jwtid: jti },
    }
  )
}

export type PasswordResetEvent = {
  entity_id?: string
  actor_type?: string
  token?: string
}

/** auth.password_reset: claim-your-account for unclaimed imports, password reset for everyone else. */
export async function handlePasswordReset(
  container: ResolverContainer,
  data: PasswordResetEvent,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<void> {
  await guarded(container, "auth.password_reset", async () => {
    const email = data.entity_id?.trim()
    if (!email || !data.token) {
      return
    }
    if (data.actor_type !== "customer" && data.actor_type !== "user") {
      loggerOf(container).warn(`[email] auth.password_reset: unsupported actor type "${data.actor_type}"`)
      return
    }
    // Medusa fires the event for actor "user" whenever ANY emailpass identity has this
    // address (a customer's too). Only an identity that belongs to an admin user
    // (app_metadata.user_id) gets the admin reset link; otherwise nothing is sent.
    if (data.actor_type === "user" && !(await isStaffIdentity(container, email))) {
      loggerOf(container).info("[email] auth.password_reset: actor user without an admin identity, nothing sent")
      return
    }
    await sendAccountLinkEmail(
      container,
      { email, token: data.token, actor: data.actor_type, trigger: "auth.password_reset" },
      config
    )
  })
}


/** Admit public reset requests before Medusa invalidates an already delivered token. */
export async function requestAccountPasswordReset(
  container: ResolverContainer,
  identifier: string,
  actor: "customer" | "user",
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<void> {
  await guarded(container, "account.password_reset", async () => {
    const locking = container.resolve(Modules.LOCKING) as {
      execute<T>(key: string, job: () => Promise<T>, options: { timeout: number; expire: number }): Promise<T>
    }
    // Shared across workers. Hold through sending so the next request sees its notification row.
    await locking.execute(`account-reset:${digest(identifier.trim().toLowerCase(), 64)}`, async () => {
      if (config.provider === "none" || !isRecipientAllowed(identifier.trim().toLowerCase(), config)) return
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
        graph(input: Record<string, unknown>): Promise<{ data: Array<Record<string, any>> }>
      }
      // The installed emailpass lookup is exact. Never case-fold into another identity.
      const { data: identities } = await query.graph({
        entity: "provider_identity",
        fields: ["entity_id", "auth_identity.app_metadata"],
        filters: { provider: "emailpass", entity_id: identifier },
        pagination: { take: 1 },
      })
      const identity = identities[0]
      if (identity?.entity_id !== identifier) return
      const metadata = identity.auth_identity?.app_metadata ?? {}
      const accountId = metadata[`${actor}_id`]
      let recipient = identifier
      if (typeof accountId === "string" && accountId) {
        const { data: accounts } = await query.graph({
          entity: actor,
          fields: ["id", "email", ...(actor === "user" ? ["metadata"] : [])],
          filters: { id: accountId },
          pagination: { take: 1 },
        })
        const account = accounts[0]
        if (account?.id !== accountId || typeof account.email !== "string" ||
          account.email.toLowerCase() !== identifier.toLowerCase() || account.metadata?.status === "DEACTIVATED") return
        recipient = account.email
      } else {
        // Registration persists the identity before the customer. Recover that unfinished signup
        // only through the customer flow, and never adopt an identity bound to another actor.
        if (actor !== "customer" || Object.entries(metadata).some(([key, value]) => key.endsWith("_id") && value != null)) return
      }
      if (await erasureBlocksEmail(container, recipient)) return
      const limited = await overHourlyLimit(container, {
        to: recipient, templates: [CLAIM_TEMPLATE, PASSWORD_RESET_TEMPLATE], limit: THROTTLES.accountLinkPerRecipient,
      })
      if (limited.over) return
      const token = await issueResetToken(container, identifier, actor)
      await sendAccountLinkEmail(container, { email: identifier, token, actor, trigger: "auth.password_reset" }, config)
    }, { timeout: 30, expire: 60 })
  })
}

/** Replaces only the emailpass reset handler; unsupported actors keep the neutral response. */
export async function passwordResetAdmission(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  // Match core's parameter route so encoded provider segments cannot bypass admission.
  if (req.params.auth_provider !== "emailpass") return next()
  const body = (req.validatedBody ?? req.body) as { identifier?: unknown } | undefined
  if (typeof body?.identifier !== "string") return next()
  const actor = req.params.actor_type
  // Neutral 201 FIRST, so the response time is the same for a known and an unknown identifier. Admission, the lock,
  // token issue and the send run after it; their errors are logged (never surfaced). The returned promise lets a
  // caller or test wait for that work; Express ignores it.
  res.sendStatus(201)
  if (actor !== "customer" && actor !== "user") return
  try {
    await requestAccountPasswordReset(req.scope, body.identifier, actor)
  } catch (error) {
    try {
      (req.scope.resolve(ContainerRegistrationKeys.LOGGER) as { error(message: string): void }).error(`[email] FAILED handler=account.password_reset.deferred: ${(error as Error)?.message ?? String(error)}`)
    } catch {}
  }
}
