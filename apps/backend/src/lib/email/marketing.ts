import { withMailLock } from "../data-requests/writer-guard"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MarketingFooter, RenderedEmail } from "../../modules/email/templates"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig, POSTAL_ADDRESS_PLACEHOLDER } from "./config"
import { emailPreferencesUrl, unsubscribeOneClickUrl, unsubscribePageUrl } from "./links"
import { decideEligibility, marketingSendBlocker, type MarketingKind, normaliseEmail } from "./marketing-rules"
import { checkEligibility, ensurePreference, lifecycleService } from "./preferences"
import { digest, type ResolverContainer, sendEmail, type SendResult } from "./send"
import { resolveTokenSecret, unsubscribeToken } from "./tokens"

// The ONLY way non-transactional email leaves the store (abandoned-cart reminders, the welcome offer, anything
// promotional later). It enforces, before anything is rendered or sent:
//   1. the suppression list (an unsubscribed address gets nothing, of any kind);
//   2. the preferences for this kind of message (reminders off, marketing consent for promotional mail);
//   3. the postal address in production (CAN-SPAM);
// and it gives the message a signed one-click unsubscribe link, an unsubscribe page link, the RFC 8058
// List-Unsubscribe / List-Unsubscribe-Post headers and the postal address in the footer.
// Transactional mail (orders, payments, account links) must NOT use it.

export type MarketingSendInput = {
  to: string
  kind: MarketingKind
  template: string
  idempotencyKey: string
  trigger: string
  resource?: { type: string; id: string }
  /** One sentence saying why this person got the message, shown in the footer. */
  reason: string
  /** The customer, when known (stored on the preference row). Medusa also makes guest customers for checkout emails. */
  customerId?: string | null
  /** True when the person has a storefront account (only then is the preferences page linked in the footer). */
  hasAccount?: boolean
  /** Builds the message around the footer this function makes. */
  render: (footer: MarketingFooter) => RenderedEmail
  requireOptInForReminders?: boolean
  source?: string
  /**
   * A staff test copy of a campaign. Skips the consent check (the test address never opted in) but NOT the suppression
   * list, the provider and production blockers, the footer or the unsubscribe link, and only ever goes to an exact address
   * on EMAIL_DEV_ALLOWLIST: anyone else is refused here, whatever the caller passes.
   */
  staffTest?: boolean
}

export type MarketingSendResult = SendResult | { status: "skipped"; reason: string }

export function buildMarketingFooter(
  config: EmailRuntimeConfig,
  preferenceId: string,
  reason: string,
  hasAccount: boolean
): MarketingFooter {
  const token = unsubscribeToken(preferenceId, resolveTokenSecret())
  return {
    reason,
    unsubscribeUrl: unsubscribePageUrl(config, token),
    oneClickUrl: unsubscribeOneClickUrl(config, token),
    preferencesUrl: hasAccount ? emailPreferencesUrl(config) : null,
    postalAddress: config.postalAddress ?? POSTAL_ADDRESS_PLACEHOLDER,
  }
}

export async function sendMarketingEmail(
  container: ResolverContainer,
  input: MarketingSendInput,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<MarketingSendResult> {
  let logger: { info(m: string): void; warn(m: string): void } = console
  try {
    logger = container.resolve(ContainerRegistrationKeys.LOGGER) as typeof logger
  } catch {
    // no logger registered (unit tests)
  }
  const ref = `template=${input.template} trigger=${input.trigger} resource=${input.resource?.id ?? "-"} key=${digest(input.idempotencyKey, 12)}`

  if (config.provider === "none") {
    logger.info(`[email] skipped (EMAIL_PROVIDER=none) ${ref}`)
    return { status: "skipped", reason: "EMAIL_PROVIDER=none" }
  }
  const blocker = marketingSendBlocker(config)
  if (blocker) {
    logger.warn(`[email] marketing mail blocked: ${blocker} ${ref}`)
    return { status: "skipped", reason: blocker }
  }
  const email = normaliseEmail(input.to)
  if (input.staffTest && (!email || !config.devAllowlist.includes(email))) {
    logger.warn(`[email] staff test refused: not an exact EMAIL_DEV_ALLOWLIST address ${ref}`)
    return { status: "skipped", reason: "not_a_test_address" }
  }
  // An unsubscribe or a preference change for this address (preferences.ts) and this dispatch wait for each other, across workers.
  return withMailLock(container, email ?? input.to, async (): Promise<MarketingSendResult> => {
    const eligibility = email
      ? await checkEligibility(container, email, input.staffTest ? "welcome_offer" : input.kind, {
          requireOptInForReminders: input.requireOptInForReminders,
        })
      : decideEligibility({ kind: input.kind, email: null, suppressed: false, preference: null })
    if (!email || !eligibility.ok) {
      const reason = eligibility.ok ? "invalid_email" : eligibility.reason
      logger.info(`[email] skipped (${reason}) ${ref}`)
      return { status: "skipped", reason }
    }

    const svc = lifecycleService(container)
    const pref = await ensurePreference(svc, email, { customerId: input.customerId, source: input.source ?? input.kind })
    const footer = buildMarketingFooter(config, pref.id, input.reason, input.hasAccount === true)
    return sendEmail(
      container,
      {
        to: email,
        template: input.template,
        rendered: input.render(footer),
        idempotencyKey: input.idempotencyKey,
        trigger: input.trigger,
        resource: input.resource,
      },
      config
    )
  })
}
