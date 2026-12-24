import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { issueResetToken, sendAccountLinkEmail } from "./account-emails"
import { scanClaimCandidates, selectEligible, type ClaimCandidate, type ClaimScan } from "./claim"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "./config"
import type { ResolverContainer, SendResult } from "./send"

export type ClaimSenderOptions = {
  /** Real sending. Without --confirm the run is always a dry run. */
  confirm: boolean
  dryRun: boolean
  /** Most emails per run. Re-run to continue: invited customers are skipped. */
  limit: number
  /** Pause between emails. */
  delayMs: number
  /** Re-invite people invited more than N days ago. null = never. */
  resendAfterDays: number | null
  /** Smoke test against exactly one imported, unclaimed address. */
  onlyEmail: string | null
}

export const DEFAULT_LIMIT = 50
export const DEFAULT_DELAY_MS = 2000
export const MAX_CONSECUTIVE_FAILURES = 5

function valueOf(argv: string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === `--${name}`) {
      const next = argv[i + 1]
      return next !== undefined && !next.startsWith("--") ? next : undefined
    }
    if (arg.startsWith(`--${name}=`)) {
      return arg.slice(name.length + 3)
    }
  }
  return undefined
}

function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) {
    return fallback
  }
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `--${name} must be a whole number, got "${raw}"`)
  }
  return n
}

export function parseClaimArgs(argv: string[]): ClaimSenderOptions {
  const has = (flag: string) => argv.includes(`--${flag}`)
  const confirm = has("confirm")
  const resend = valueOf(argv, "resend-after-days")
  return {
    confirm,
    // No --confirm, or an explicit --dry-run (which wins over --confirm): never send.
    dryRun: !confirm || has("dry-run"),
    limit: positiveInt(valueOf(argv, "limit"), DEFAULT_LIMIT, "limit"),
    delayMs: positiveInt(valueOf(argv, "delay-ms"), DEFAULT_DELAY_MS, "delay-ms"),
    resendAfterDays: resend === undefined ? null : positiveInt(resend, 0, "resend-after-days"),
    onlyEmail: valueOf(argv, "only-email")?.trim() || null,
  }
}

export type ClaimSummary = {
  dryRun: boolean
  provider: string
  customersScanned: number
  imported: number
  unclaimed: number
  alreadyInvited: number
  eligible: number
  batch: number
  sent: number
  skipped: number
  failed: number
  aborted: boolean
}

export type ClaimSenderDeps = {
  scan: (container: ResolverContainer) => Promise<ClaimScan>
  sendOne: (container: ResolverContainer, candidate: ClaimCandidate, config: EmailRuntimeConfig) => Promise<SendResult>
  sleep: (ms: number) => Promise<void>
  now: () => number
}

export const defaultDeps: ClaimSenderDeps = {
  scan: scanClaimCandidates,
  sendOne: async (container, candidate, config) => {
    const token = await issueResetToken(container, candidate.email, "customer")
    return sendAccountLinkEmail(
      container,
      { email: candidate.email, token, actor: "customer", kind: "claim", trigger: "bulk-claim" },
      config
    )
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
}

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }

/**
 * Bulk "claim your account" sender. Counts are logged, addresses never are.
 * Dry run (the default) loads and counts but creates no tokens and sends nothing.
 */
export async function runClaimSender(
  container: ResolverContainer,
  options: ClaimSenderOptions,
  deps: ClaimSenderDeps = defaultDeps,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<ClaimSummary> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const scan = await deps.scan(container)
  const unclaimedNotInvited = scan.candidates.filter((c) => !c.invitedAt).length
  const eligible = selectEligible(scan.candidates, {
    now: deps.now(),
    resendAfterDays: options.resendAfterDays,
    onlyEmail: options.onlyEmail,
  })
  const batch = eligible.slice(0, options.limit)

  const summary: ClaimSummary = {
    dryRun: options.dryRun,
    provider: config.provider,
    customersScanned: scan.customersScanned,
    imported: scan.imported,
    unclaimed: scan.unclaimed,
    alreadyInvited: scan.unclaimed - unclaimedNotInvited,
    eligible: eligible.length,
    batch: batch.length,
    sent: 0,
    skipped: 0,
    failed: 0,
    aborted: false,
  }

  const line = () =>
    `[claim-emails] ${options.dryRun ? "DRY RUN" : "SEND"} provider=${summary.provider} ` +
    `customers=${summary.customersScanned} imported=${summary.imported} unclaimed=${summary.unclaimed} ` +
    `already_invited=${summary.alreadyInvited} eligible=${summary.eligible} this_run=${summary.batch}`

  if (options.dryRun) {
    logger.info(line())
    logger.info(
      options.confirm
        ? "[claim-emails] --dry-run given: nothing was created or sent."
        : "[claim-emails] Nothing was sent. To send: npx medusa exec ./src/scripts/send-claim-emails.ts -- --confirm [--limit=N --delay-ms=N]"
    )
    return summary
  }

  if (config.provider === "none") {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "EMAIL_PROVIDER=none: claim emails cannot be sent. Choose a provider first."
    )
  }
  if (config.provider === "local") {
    logger.warn("[claim-emails] EMAIL_PROVIDER=local: emails are only written to the log, nobody is mailed.")
  }
  logger.info(line())

  let consecutiveFailures = 0
  for (let i = 0; i < batch.length; i++) {
    let result: SendResult
    try {
      result = await deps.sendOne(container, batch[i], config)
    } catch (error) {
      result = { status: "failed", reason: (error as Error).message }
    }
    if (result.status === "sent") {
      summary.sent++
      consecutiveFailures = 0
    } else if (result.status === "skipped") {
      summary.skipped++
    } else {
      summary.failed++
      consecutiveFailures++
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        summary.aborted = true
        logger.error(`[claim-emails] ${consecutiveFailures} failures in a row: stopping. Fix the provider and re-run.`)
        break
      }
    }
    if (i < batch.length - 1 && options.delayMs > 0) {
      await deps.sleep(options.delayMs)
    }
  }
  logger.info(
    `[claim-emails] done: sent=${summary.sent} skipped=${summary.skipped} failed=${summary.failed}` +
      `${summary.aborted ? " (aborted)" : ""}`
  )
  return summary
}
