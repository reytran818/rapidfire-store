import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { renderTemplate, STORE_NEWS_TEMPLATE, type MarketingFooter, type RenderedEmail } from "../../modules/email/templates"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig, POSTAL_ADDRESS_PLACEHOLDER } from "../email/config"
import { buildMarketingFooter, sendMarketingEmail } from "../email/marketing"
import { marketingSendBlockers } from "../email/marketing-rules"
import { lifecycleService } from "../email/preferences"
import { digest, type ResolverContainer } from "../email/send"
import { audiencePage, countAudience } from "./audience"
import { type Campaign, campaignId, screenCampaign } from "./campaign"

// Promotional campaigns ("store news"). Every message goes through sendMarketingEmail (kind "marketing": confirmed opt-in,
// suppression list, unsubscribe link, postal address, advertisement line). Nothing is sent unless staff have switched
// campaigns_enabled on in the lifecycle settings, the provider is a real one and, in production, the postal address and
// the compliance footer are set. Idempotent per campaign and recipient: the notification module refuses a second email
// with the same key, so re-running a batch, or the whole campaign, mails nobody twice.

export const CAMPAIGN_BATCH_DEFAULT = 50
export const CAMPAIGN_BATCH_MAX = 100
/** Stop a batch after this many failures in a row (a provider outage should not burn through the whole list). */
export const CAMPAIGN_MAX_CONSECUTIVE_FAILURES = 5
export const CAMPAIGN_TRIGGER = "campaign.send"
export const CAMPAIGN_REASON = "You are receiving this because you asked to get Rapid Fire news and offers by email."

export type CampaignBatchResult = {
  campaign_id: string
  /** Audience rows looked at in this batch. */
  processed: number
  sent: number
  failed: number
  skipped: Record<string, number>
  /** Pass back as `cursor` to continue; null when the audience is exhausted. */
  next_cursor: string | null
  done: boolean
  stopped?: "too_many_failures"
}

function notAllowed(message: string): never {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message)
}

function brandOf(config: EmailRuntimeConfig) {
  return { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
}

function render(campaign: Campaign, footer: MarketingFooter, config: EmailRuntimeConfig, testNote: string | null): RenderedEmail {
  return renderTemplate(
    {
      template: STORE_NEWS_TEMPLATE,
      data: {
        subject: campaign.subject,
        headline: campaign.headline,
        paragraphs: campaign.paragraphs,
        shopUrl: campaign.shop_link ? `${config.storefrontUrl}/us/store` : null,
        marketing: footer,
        testNote,
      },
    },
    brandOf(config)
  )
}

/** The message as it will look, with a stand-in footer (the real one carries each person's signed link). */
export function previewCampaign(campaign: Campaign, config: EmailRuntimeConfig = loadEmailRuntimeConfig()) {
  const screening = screenCampaign(campaign)
  const footer: MarketingFooter = {
    reason: CAMPAIGN_REASON,
    unsubscribeUrl: `${config.storefrontUrl}/us/unsubscribe`,
    oneClickUrl: `${config.storefrontUrl}/api/email/unsubscribe`,
    preferencesUrl: null,
    postalAddress: config.postalAddress ?? POSTAL_ADDRESS_PLACEHOLDER,
  }
  const rendered = render(campaign, footer, config, null)
  return {
    campaign_id: campaignId(campaign),
    screening,
    /** False when the advertising screen blocks the text: it can be neither tested nor sent. */
    sendable: !screening.blocked,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  }
}

/** Exact addresses on EMAIL_DEV_ALLOWLIST ("@domain" entries are not addresses). */
export function testAddresses(config: EmailRuntimeConfig): string[] {
  return config.devAllowlist.filter((entry) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry)).slice(0, 5)
}

async function assertCanSend(
  container: ResolverContainer,
  campaign: Campaign,
  config: EmailRuntimeConfig,
  options: { acknowledgeFlags: boolean; requireEnabled: boolean }
) {
  // The staff test skips the campaigns_enabled switch on purpose: that switch unlocks the REAL send, and seeing the
  // message in a mailbox must not push anyone to turn it on. The test still goes only to exact EMAIL_DEV_ALLOWLIST
  // addresses and keeps the provider, footer and advertising-screen checks.
  const settings = options.requireEnabled ? await lifecycleService(container).getSettings() : null
  if (settings && !settings.campaigns_enabled) {
    notAllowed("Email campaigns are switched off. Switch them on in the settings above first; nothing is sent while they are off.")
  }
  if (config.provider === "none") {
    notAllowed("Email is off (EMAIL_PROVIDER=none), so nothing can be sent.")
  }
  const blockers = marketingSendBlockers(config)
  if (blockers.length) {
    notAllowed(`Promotional email is blocked until: ${blockers.join("; ")}.`)
  }
  const screening = screenCampaign(campaign)
  if (screening.blocked) {
    const found = screening.violations.filter((v) => v.severity === "block").map((v) => `"${v.match}" (${v.message})`)
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `The message breaks the advertising rules and cannot be sent: ${found.join("; ")}`
    )
  }
  if (screening.flagged && !options.acknowledgeFlags) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "The message has words to double check (see the list). Read them and confirm before sending."
    )
  }
}

/** Emails to staff test addresses only (exact EMAIL_DEV_ALLOWLIST entries); needs no consent, never touches customers. */
export async function sendCampaignTest(
  container: ResolverContainer,
  campaign: Campaign,
  options: { config?: EmailRuntimeConfig; now?: number } = {}
): Promise<{ campaign_id: string; addresses: number; sent: number; skipped: Record<string, number>; failed: number }> {
  const config = options.config ?? loadEmailRuntimeConfig()
  await assertCanSend(container, campaign, config, { acknowledgeFlags: true, requireEnabled: false })
  const addresses = testAddresses(config)
  if (!addresses.length) {
    notAllowed("No test address is set. Add an address to EMAIL_DEV_ALLOWLIST (the server settings) to send a test.")
  }
  const id = campaignId(campaign)
  const stamp = options.now ?? Date.now()
  const out = { campaign_id: id, addresses: addresses.length, sent: 0, skipped: {} as Record<string, number>, failed: 0 }
  for (const to of addresses) {
    const result = await sendMarketingEmail(
      container,
      {
        to,
        kind: "marketing",
        staffTest: true,
        template: STORE_NEWS_TEMPLATE,
        idempotencyKey: `${STORE_NEWS_TEMPLATE}:test:${id}:${digest(to, 12)}:${stamp}`,
        trigger: "campaign.test",
        resource: { type: "campaign_test", id },
        reason: CAMPAIGN_REASON,
        source: "campaign_test",
        render: (footer) => render(campaign, footer, config, "Test copy for staff. Nothing was sent to customers."),
      },
      config
    )
    if (result.status === "sent") out.sent++
    else if (result.status === "failed") out.failed++
    else out.skipped[result.reason] = (out.skipped[result.reason] ?? 0) + 1
  }
  return out
}

/**
 * One batch of the live send. `cursor` is the `next_cursor` of the previous batch (null/absent for the first). The audience
 * is read fresh on every batch, so someone who unsubscribed in between is not mailed. Safe to repeat.
 */
export async function sendCampaignBatch(
  container: ResolverContainer,
  campaign: Campaign,
  options: { config?: EmailRuntimeConfig; cursor?: string | null; batchSize?: number; acknowledgeFlags?: boolean } = {}
): Promise<CampaignBatchResult> {
  const config = options.config ?? loadEmailRuntimeConfig()
  await assertCanSend(container, campaign, config, { acknowledgeFlags: options.acknowledgeFlags === true, requireEnabled: true })
  const id = campaignId(campaign)
  const size = Math.min(Math.max(Math.floor(options.batchSize ?? CAMPAIGN_BATCH_DEFAULT) || CAMPAIGN_BATCH_DEFAULT, 1), CAMPAIGN_BATCH_MAX)
  const locking = container.resolve(Modules.LOCKING) as {
    execute<T>(key: string, job: () => Promise<T>, options: { timeout: number; expire: number }): Promise<T>
  }

  return locking.execute(
    `email-campaign:${id}`,
    async (): Promise<CampaignBatchResult> => {
      const page = await audiencePage(lifecycleService(container), { after: options.cursor ?? null, limit: size })
      const result: CampaignBatchResult = { campaign_id: id, processed: 0, sent: 0, failed: 0, skipped: {}, next_cursor: page.next_cursor, done: false }
      let consecutiveFailures = 0
      for (const member of page.members) {
        const outcome = await sendMarketingEmail(
          container,
          {
            to: member.email,
            kind: "marketing",
            template: STORE_NEWS_TEMPLATE,
            idempotencyKey: `${STORE_NEWS_TEMPLATE}:${id}:${digest(member.email, 20)}`,
            trigger: CAMPAIGN_TRIGGER,
            resource: { type: "campaign", id },
            reason: CAMPAIGN_REASON,
            customerId: member.customer_id,
            hasAccount: Boolean(member.customer_id),
            source: "campaign",
            render: (footer) => render(campaign, footer, config, null),
          },
          config
        )
        result.processed++
        if (outcome.status === "sent") {
          result.sent++
          consecutiveFailures = 0
        } else if (outcome.status === "failed") {
          result.failed++
          consecutiveFailures++
          if (consecutiveFailures >= CAMPAIGN_MAX_CONSECUTIVE_FAILURES) {
            result.stopped = "too_many_failures"
            result.next_cursor = member.preference_id
            break
          }
        } else {
          result.skipped[outcome.reason] = (result.skipped[outcome.reason] ?? 0) + 1
          consecutiveFailures = 0
        }
      }
      result.done = !result.stopped && result.next_cursor === null
      try {
        const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { info(m: string): void }
        logger.info(
          `[email] campaign batch id=${id} processed=${result.processed} sent=${result.sent} failed=${result.failed} done=${result.done}`
        )
      } catch {
        // no logger (unit tests)
      }
      return result
    },
    { timeout: 10, expire: 300 }
  )
}

/** How many emails of this campaign the notification log already holds (null when it cannot be counted). */
export async function campaignProgress(container: ResolverContainer, id: string): Promise<number | null> {
  try {
    const notifications = container.resolve(Modules.NOTIFICATION) as {
      listAndCountNotifications?: (filters: Record<string, unknown>, config?: Record<string, unknown>) => Promise<[unknown[], number]>
    }
    if (typeof notifications.listAndCountNotifications !== "function") {
      return null
    }
    const [, count] = await notifications.listAndCountNotifications(
      { template: STORE_NEWS_TEMPLATE, resource_id: id, status: "success" },
      { take: 1 }
    )
    return count
  } catch {
    return null
  }
}

/** Switch state, readiness and the audience size for the admin page. Sends nothing. */
export async function campaignAudienceSummary(container: ResolverContainer, config: EmailRuntimeConfig = loadEmailRuntimeConfig()) {
  const svc = lifecycleService(container)
  const settings = await svc.getSettings()
  return {
    enabled: settings.campaigns_enabled,
    audience: await countAudience(svc),
    test_addresses: testAddresses(config).length,
    provider: config.provider,
    sends_real_email: config.provider === "resend" || config.provider === "sendgrid",
    blockers: marketingSendBlockers(config),
    dev_allowlist_active: !config.production && (config.provider === "resend" || config.provider === "sendgrid"),
    postal_address_set: Boolean(config.postalAddress),
  }
}

export { buildMarketingFooter }
