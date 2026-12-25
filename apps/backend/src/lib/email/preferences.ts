import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import type EmailLifecycleModuleService from "../../modules/email-lifecycle/service"
import { suppressionHash } from "./suppression-hash"
import { withMailLock } from "../data-requests/writer-guard"
import { EMAIL_LIFECYCLE_MODULE } from "../../modules/email-lifecycle"
import {
  CONFIRM_TTL_SECONDS,
  confirmToken,
  resolveTokenSecret,
  verifyToken,
} from "./tokens"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "./config"
import { confirmSubscriptionUrl } from "./links"
import { decideEligibility, maskEmail, type MarketingKind, normaliseEmail } from "./marketing-rules"
import { singleLine } from "./order-view"
import { digest, type ResolverContainer, sendEmail, type SendResult } from "./send"
import { overHourlyLimit } from "./throttle"
import { MARKETING_CONFIRM_TEMPLATE, renderTemplate } from "../../modules/email/templates"

// Server-side email preferences and the suppression list (tables in src/modules/email-lifecycle). Customers
// change them only through the authenticated store route, which takes the customer from the auth token; the
// address in a preference row is always the customer's account email, never a value from the request body.

type Svc = EmailLifecycleModuleService
type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }

export type PreferenceRow = {
  id: string
  email: string
  customer_id: string | null
  marketing: "none" | "pending" | "confirmed"
  marketing_requested_at: Date | string | null
  marketing_confirmed_at: Date | string | null
  cart_reminders: boolean
  stock_alerts?: boolean
  reorder_reminders?: boolean
  source: string | null
}

export type SuppressionRow = { id: string; email: string; reason: "unsubscribed" | "bounce" | "complaint" | "manual" }

/** Hourly cap on confirmation emails per recipient (anyone can ask for one for any address). */
export const MARKETING_CONFIRM_PER_HOUR = 3

export function lifecycleService(container: ResolverContainer): Svc {
  return container.resolve(EMAIL_LIFECYCLE_MODULE) as Svc
}

function loggerOf(container: ResolverContainer): Logger {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return console
  }
}

const isDuplicate = (error: unknown) => /unique|duplicate|already exists/i.test((error as Error)?.message ?? "")

export async function findPreference(svc: Svc, email: string): Promise<PreferenceRow | null> {
  const [row] = await svc.listEmailPreferences({ email }, { take: 1 })
  return (row as PreferenceRow | undefined) ?? null
}

export async function findSuppression(svc: Svc, email: string): Promise<SuppressionRow | null> {
  const [erased] = await svc.listEmailSuppressions({ email: suppressionHash(email) }, { take: 1 })
  if (erased) return erased as SuppressionRow
  const [row] = await svc.listEmailSuppressions({ email }, { take: 1 })
  return (row as SuppressionRow | undefined) ?? null
}

/** The row for this address; created with the defaults (marketing off, reminders on) when missing. */
export async function ensurePreference(
  svc: Svc,
  emailRaw: string,
  extra: { customerId?: string | null; source?: string } = {}
): Promise<PreferenceRow> {
  const email = normaliseEmail(emailRaw)
  if (!email) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid email")
  }
  const existing = await findPreference(svc, email)
  if (existing) {
    if (extra.customerId && existing.customer_id !== extra.customerId) {
      await svc.updateEmailPreferences({ id: existing.id, customer_id: extra.customerId })
      return { ...existing, customer_id: extra.customerId }
    }
    return existing
  }
  try {
    return (await svc.createEmailPreferences({
      email,
      customer_id: extra.customerId ?? null,
      source: extra.source ?? null,
    })) as PreferenceRow
  } catch (error) {
    if (!isDuplicate(error)) {
      throw error
    }
    const again = await findPreference(svc, email)
    if (!again) {
      throw error
    }
    return again
  }
}

/** May this address get a non-transactional message of this kind? (suppression list first, then preferences). */
export async function checkEligibility(
  container: ResolverContainer,
  emailRaw: string,
  kind: MarketingKind,
  options: { requireOptInForReminders?: boolean } = {}
) {
  const email = normaliseEmail(emailRaw)
  const svc = lifecycleService(container)
  if (!email) {
    return decideEligibility({ kind, email: null, suppressed: false, preference: null })
  }
  const [suppression, preference] = await Promise.all([findSuppression(svc, email), findPreference(svc, email)])
  return decideEligibility({
    kind,
    email,
    suppressed: Boolean(suppression),
    preference,
    requireOptInForReminders: options.requireOptInForReminders,
  })
}

/**
 * One-click unsubscribe: puts the address on the suppression list (no non-transactional mail of any kind)
 * and drops marketing consent. Idempotent. A stronger reason already on the list (complaint, bounce, manual)
 * is kept.
 */
export async function unsubscribePreference(
  container: ResolverContainer,
  preferenceId: string,
  source = "unsubscribe_link"
): Promise<{ ok: true; email: string } | { ok: false; reason: "unknown" }> {
  const svc = lifecycleService(container)
  const [pref] = await svc.listEmailPreferences({ id: preferenceId }, { take: 1 })
  if (!pref) {
    return { ok: false, reason: "unknown" }
  }
  const row = pref as PreferenceRow
  if (!(await findSuppression(svc, row.email))) {
    try {
      // Not between the check and the dispatch of a message that is on its way to this address (marketing.ts).
      await withMailLock(container, row.email, () => svc.createEmailSuppressions({ email: row.email, reason: "unsubscribed", source }))
    } catch (error) {
      if (!isDuplicate(error)) {
        throw error
      }
    }
  }
  await svc.updateEmailPreferences({
    id: row.id,
    marketing: "none",
    marketing_requested_at: null,
    source,
  })
  return { ok: true, email: row.email }
}

export type PreferenceView = {
  /** Order and account email: always on, shown for clarity. */
  transactional: true
  marketing: "none" | "pending" | "confirmed"
  cart_reminders: boolean
  /** "Email me when it's back" notices. */
  stock_alerts: boolean
  /** "Running low?" reorder reminders (also need marketing confirmed). */
  reorder_reminders: boolean
  /** The address used an unsubscribe link: no marketing or reminder mail until it confirms again. */
  unsubscribed: boolean
}

/** What the account page shows. Rows that do not exist yet read as the defaults. */
export async function viewPreference(container: ResolverContainer, emailRaw: string): Promise<PreferenceView> {
  const email = normaliseEmail(emailRaw)
  const svc = lifecycleService(container)
  const [pref, suppression] = email
    ? await Promise.all([findPreference(svc, email), findSuppression(svc, email)])
    : [null, null]
  return {
    transactional: true,
    marketing: pref?.marketing ?? "none",
    cart_reminders: suppression ? false : (pref?.cart_reminders ?? true),
    stock_alerts: suppression ? false : (pref?.stock_alerts ?? true),
    reorder_reminders: suppression ? false : (pref?.reorder_reminders ?? true),
    unsubscribed: suppression?.reason === "unsubscribed",
  }
}

/**
 * Turns a customer's stock-alert or reorder switch on or off. Turning either ON for an address on the suppression
 * list is refused: coming back from an unsubscribe goes through the confirmation email (as for reminders).
 */
export async function setPreferenceSwitch(
  container: ResolverContainer,
  args: { email: string; customerId: string; field: "stock_alerts" | "reorder_reminders"; enabled: boolean }
): Promise<{ ok: true } | { ok: false; reason: "suppressed" }> {
  const svc = lifecycleService(container)
  const pref = await ensurePreference(svc, args.email, { customerId: args.customerId, source: "account" })
  if (args.enabled && (await findSuppression(svc, pref.email))) {
    return { ok: false, reason: "suppressed" }
  }
  await withMailLock(container, pref.email, () => svc.updateEmailPreferences({ id: pref.id, [args.field]: args.enabled, source: "account" } as never))
  return { ok: true }
}

export async function setCartReminders(
  container: ResolverContainer,
  args: { email: string; customerId: string; enabled: boolean }
): Promise<{ ok: true } | { ok: false; reason: "suppressed" }> {
  const svc = lifecycleService(container)
  const pref = await ensurePreference(svc, args.email, { customerId: args.customerId, source: "account" })
  if (args.enabled && (await findSuppression(svc, pref.email))) {
    // Coming back from an unsubscribe (or a complaint) goes through the confirmation email.
    return { ok: false, reason: "suppressed" }
  }
  await withMailLock(container, pref.email, () => svc.updateEmailPreferences({ id: pref.id, cart_reminders: args.enabled, source: "account" }))
  return { ok: true }
}

export type OptInResult =
  | { ok: true; state: "pending"; emailSent: boolean; alreadyPending?: boolean }
  | { ok: true; state: "confirmed" }
  | { ok: false; reason: "blocked" | "throttled" }

/**
 * Double opt-in, step 1. Marks the address "pending" and emails a confirmation link to that address. Nothing
 * is marketed to it until the link is used (step 2, confirmMarketing). Asking again while a request is fresh
 * (under 24 hours) does not send another email. An address blocked for a complaint, a bounce or by staff
 * cannot opt in here.
 */
export async function requestMarketingOptIn(
  container: ResolverContainer,
  args: { email: string; customerId?: string | null; firstName?: string | null; source: string },
  config: EmailRuntimeConfig = loadEmailRuntimeConfig(),
  now: number = Date.now()
): Promise<OptInResult> {
  const svc = lifecycleService(container)
  const pref = await ensurePreference(svc, args.email, { customerId: args.customerId, source: args.source })
  const suppression = await findSuppression(svc, pref.email)
  if (suppression && suppression.reason !== "unsubscribed") {
    return { ok: false, reason: "blocked" }
  }
  if (pref.marketing === "confirmed" && !suppression) {
    return { ok: true, state: "confirmed" }
  }
  const requestedAt = pref.marketing_requested_at ? new Date(pref.marketing_requested_at).getTime() : 0
  const fresh = pref.marketing === "pending" && requestedAt > 0 && now - requestedAt < 24 * 3_600_000
  if (fresh) {
    return { ok: true, state: "pending", emailSent: false, alreadyPending: true }
  }
  const limited = await overHourlyLimit(container, {
    to: pref.email,
    templates: [MARKETING_CONFIRM_TEMPLATE],
    limit: MARKETING_CONFIRM_PER_HOUR,
    now,
  })
  if (limited.over) {
    return { ok: false, reason: "throttled" }
  }

  const stamp = new Date(now)
  await svc.updateEmailPreferences({
    id: pref.id,
    marketing: "pending",
    marketing_requested_at: stamp,
    source: args.source,
  })
  const token = confirmToken(pref.id, now, resolveTokenSecret(), now)
  const rendered = renderTemplate(
    {
      template: MARKETING_CONFIRM_TEMPLATE,
      data: {
        firstName: singleLine(args.firstName, 60),
        confirmUrl: confirmSubscriptionUrl(config, token),
        expiresInDays: CONFIRM_TTL_SECONDS / 86_400,
      },
    },
    { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
  )
  const sent: SendResult = await sendEmail(
    container,
    {
      to: pref.email,
      template: MARKETING_CONFIRM_TEMPLATE,
      rendered,
      idempotencyKey: `${MARKETING_CONFIRM_TEMPLATE}:${pref.id}:${Math.floor(now / 1000)}`,
      trigger: "marketing.opt_in",
      resource: { type: "email_preference", id: pref.id },
    },
    config
  )
  loggerOf(container).info(
    `[email] marketing opt-in requested for ${digest(pref.email, 12)} source=${args.source} sent=${sent.status}`
  )
  return { ok: true, state: "pending", emailSent: sent.status === "sent" }
}

export type ConfirmResult =
  | { ok: true; email: string }
  | { ok: false; reason: "invalid" | "expired" | "superseded" | "unknown" }

/**
 * Double opt-in, step 2: the link in the confirmation email. The token must be a "confirm" token whose request
 * stamp equals the row's current request, so a link from before an unsubscribe or a newer request never
 * revives consent. Confirming also lifts an "unsubscribed" suppression (the person asked to come back).
 */
export async function confirmMarketing(container: ResolverContainer, token: unknown): Promise<ConfirmResult> {
  const checked = verifyToken(token, "confirm", resolveTokenSecret())
  if (!checked.ok) {
    return { ok: false, reason: checked.reason === "expired" ? "expired" : "invalid" }
  }
  const svc = lifecycleService(container)
  const [pref] = await svc.listEmailPreferences({ id: checked.payload.i }, { take: 1 })
  if (!pref) {
    return { ok: false, reason: "unknown" }
  }
  const row = pref as PreferenceRow
  const requestedAt = row.marketing_requested_at ? Math.floor(new Date(row.marketing_requested_at).getTime() / 1000) : null
  if (row.marketing === "confirmed") {
    return { ok: true, email: row.email }
  }
  if (row.marketing !== "pending" || requestedAt === null || requestedAt !== checked.payload.t) {
    return { ok: false, reason: "superseded" }
  }
  const suppression = await findSuppression(svc, row.email)
  if (suppression && suppression.reason !== "unsubscribed") {
    return { ok: false, reason: "superseded" }
  }
  if (suppression) {
    await svc.deleteEmailSuppressions(suppression.id)
  }
  await svc.updateEmailPreferences({
    id: row.id,
    marketing: "confirmed",
    marketing_confirmed_at: new Date(),
    cart_reminders: true,
    source: "confirm_link",
  })
  return { ok: true, email: row.email }
}

/** Turning marketing off in the account: immediate, no email, no suppression (they can turn it on again). */
export async function turnMarketingOff(
  container: ResolverContainer,
  args: { email: string; customerId: string }
): Promise<void> {
  const svc = lifecycleService(container)
  const pref = await ensurePreference(svc, args.email, { customerId: args.customerId, source: "account" })
  await withMailLock(container, pref.email, () => svc.updateEmailPreferences({
    id: pref.id,
    marketing: "none",
    marketing_requested_at: null,
    source: "account",
  }))
}

export { maskEmail }
