import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { renderTemplate, VERIFY_EMAIL_TEMPLATE, WELCOME_TEMPLATE } from "../../modules/email/templates"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "./config"
import { emailPreferencesUrl } from "./links"
import { sendMarketingEmail } from "./marketing"
import { normaliseEmail } from "./marketing-rules"
import { singleLine } from "./order-view"
import { checkEligibility, lifecycleService } from "./preferences"
import { digest, guarded, type ResolverContainer, sendEmail } from "./send"
import { overHourlyLimit } from "./throttle"
import { isVerifiedImport } from "./claim"

// Welcome email (A10) for NEW storefront registrations, sent from the customer.created event.
//  - Imported customers never get it: the importer writes customers straight through the module (no event),
//    and a verified import (isVerifiedImport) is skipped on top of that. They get the claim email instead.
//  - Only customers with an account (has_account) get it, never staff-made guest records.
//  - Without a coupon it is a plain "your account is ready" message (transactional). With a promotion code
//    from settings it is promotional: it goes through sendMarketingEmail (suppression list, unsubscribe,
//    postal address).
//  - Idempotent per customer.

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }
type QueryLike = { graph: (args: Record<string, unknown>) => Promise<{ data: Array<Record<string, any>> }> }

/** Younger than this: a registration. Older customers replayed through the event (a retry) are not welcomed. */
export const WELCOME_MAX_AGE_MS = 6 * 3_600_000

type PromotionLookup = {
  listPromotions: (
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ) => Promise<Array<{ id: string; status?: string | null; campaign?: { starts_at?: string | Date | null; ends_at?: string | Date | null } | null }>>
}

/**
 * Is the welcome code still a live promotion? The setting is only a code string; the promotion behind it can be switched
 * to draft, deleted or run out of its campaign window after it was saved. An email must never print a code that does
 * nothing, and a lookup that fails counts as "cannot confirm": no code.
 */
export async function welcomeCodeIsActive(container: ResolverContainer, code: string, now: number): Promise<boolean> {
  try {
    const promotions = container.resolve(Modules.PROMOTION) as PromotionLookup
    const [promotion] = await promotions.listPromotions({ code }, { select: ["id", "status"], relations: ["campaign"], take: 1 })
    if (!promotion || promotion.status !== "active") {
      return false
    }
    const starts = promotion.campaign?.starts_at ? new Date(promotion.campaign.starts_at).getTime() : null
    const ends = promotion.campaign?.ends_at ? new Date(promotion.campaign.ends_at).getTime() : null
    return !((starts !== null && now < starts) || (ends !== null && now > ends))
  } catch {
    return false
  }
}

export async function handleCustomerCreated(
  container: ResolverContainer,
  customerId: string,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig(),
  now: number = Date.now(),
  options: { skipAgeCheck?: boolean } = {}
): Promise<void> {
  await guarded(container, "customer.created", async () => {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
    const settings = await lifecycleService(container).getSettings()
    if (!settings.welcome_enabled) {
      return
    }
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryLike
    const { data } = await query.graph({
      entity: "customer",
      fields: [
        "id",
        "email",
        "first_name",
        "has_account",
        "created_at",
        "metadata",
        "loyalty_account.id",
        "loyalty_account.legacy_user_id",
        "loyalty_account.customer_id",
      ],
      filters: { id: customerId },
    })
    const customer = data[0]
    const email = normaliseEmail(customer?.email ?? "")
    if (!customer || !email || !customer.has_account) {
      return
    }
    const created = Date.parse(String(customer.created_at))
    if (!options.skipAgeCheck && Number.isFinite(created) && now - created > WELCOME_MAX_AGE_MS) {
      logger.info(`[email] customer.created: ${customerId} is not a new registration, no welcome`)
      return
    }
    if (isVerifiedImport(customer as Parameters<typeof isVerifiedImport>[0])) {
      logger.info(`[email] customer.created: ${customerId} is a verified import, no welcome`)
      return
    }

    const brand = {
      storefrontUrl: config.storefrontUrl,
      complianceFooter: config.complianceFooter,
      supportEmail: config.supportEmail,
    }
    const firstName = singleLine(customer.first_name, 60)
    // Re-checked now: a code whose promotion is no longer live is skipped and the plain account welcome goes out.
    const configured = settings.welcome_coupon_code
    const couponCode = configured && (await welcomeCodeIsActive(container, configured, now)) ? configured : null
    if (configured && !couponCode) {
      logger.warn(`[email] customer.created: welcome code is not an active promotion, sending the welcome without it`)
    }
    const base = {
      firstName,
      shopUrl: `${config.storefrontUrl}/us`,
      accountUrl: `${config.storefrontUrl}/us/account`,
      preferencesUrl: emailPreferencesUrl(config),
      couponCode,
    }

    if (!couponCode) {
      // Not promotional, but a person on the suppression list asked not to hear from us except about orders: honour it.
      const eligible = await checkEligibility(container, email, "welcome_offer")
      if (!eligible.ok) {
        logger.info(`[email] customer.created: ${customerId} is on the suppression list, no welcome`)
        return
      }
      await sendEmail(
        container,
        {
          to: email,
          template: WELCOME_TEMPLATE,
          rendered: renderTemplate({ template: WELCOME_TEMPLATE, data: { ...base, marketing: null } }, brand),
          idempotencyKey: `${WELCOME_TEMPLATE}:${customerId}`,
          trigger: "customer.created",
          resource: { type: "customer", id: customerId },
        },
        config
      )
      return
    }
    await sendMarketingEmail(
      container,
      {
        to: email,
        kind: "welcome_offer",
        template: WELCOME_TEMPLATE,
        idempotencyKey: `${WELCOME_TEMPLATE}:${customerId}`,
        trigger: "customer.created",
        resource: { type: "customer", id: customerId },
        reason: "You are receiving this because you created a Rapid Fire account with this email address.",
        customerId,
        hasAccount: true,
        source: "signup",
        render: (footer) => renderTemplate({ template: WELCOME_TEMPLATE, data: { ...base, marketing: footer } }, brand),
      },
      config
    )
  })
}

// ---- Account email verification (A4) ------------------------------------------------------------------------
// Medusa 2.16+ can require a verified email at sign-in (http.authVerificationsPerActor in medusa-config.ts). It is
// OFF here (see DECISIONS.md), so this sender stays dormant: it only runs when the owner turns that config on and
// Medusa emits auth.verification_requested.

export type VerificationRequested = {
  entity_id?: string
  entity_type?: string
  code?: string
  expires_at?: string | Date | null
}

export async function handleVerificationRequested(
  container: ResolverContainer,
  data: VerificationRequested,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig(),
  now: number = Date.now()
): Promise<void> {
  await guarded(container, "auth.verification_requested", async () => {
    const email = normaliseEmail(data.entity_id ?? "")
    if (data.entity_type !== "email" || !email || !data.code) {
      return
    }
    // Anyone can request a verification email for any address while signing up: at most 3 per hour.
    const limited = await overHourlyLimit(container, { to: email, templates: [VERIFY_EMAIL_TEMPLATE], limit: 3, now })
    if (limited.over) {
      return
    }
    const expires = data.expires_at ? Date.parse(String(data.expires_at)) : NaN
    const minutes = Number.isFinite(expires) ? Math.max(1, Math.round((expires - now) / 60_000)) : 60
    await sendEmail(
      container,
      {
        to: email,
        template: VERIFY_EMAIL_TEMPLATE,
        rendered: renderTemplate(
          {
            template: VERIFY_EMAIL_TEMPLATE,
            data: {
              verifyUrl: `${config.storefrontUrl}/us/verify-account?token=${encodeURIComponent(data.code)}`,
              expiresInMinutes: minutes,
            },
          },
          { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
        ),
        idempotencyKey: `${VERIFY_EMAIL_TEMPLATE}:${digest(data.code, 24)}`,
        trigger: "auth.verification_requested",
        resource: { type: "email", id: digest(email, 12) },
      },
      config
    )
  })
}
