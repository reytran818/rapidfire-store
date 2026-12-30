import { MedusaError } from "@medusajs/framework/utils"

// Email configuration, read from the environment. Kept free of Medusa runtime
// imports (other than MedusaError) so medusa-config.ts, the subscribers, the
// scripts and the unit tests all share one definition.
//
//   EMAIL_PROVIDER   local | resend | sendgrid | none
//                    unset: "local" outside production, a startup error in production
//   EMAIL_FROM       "Rapid Fire <orders@your-verified-domain>" (resend, sendgrid)
//   RESEND_API_KEY / SENDGRID_API_KEY
//   EMAIL_REPLY_TO   optional reply-to / support address
//   STAFF_ALERT_EMAILS  comma list that gets the staff alerts
//   EMAIL_DEV_ALLOWLIST outside production a real provider only mails these
//                    addresses (or @domain entries); everything else is skipped
//   EMAIL_COMPLIANCE_FOOTER  replaces the 21+ footer placeholder text
//   EMAIL_POSTAL_ADDRESS     the business's postal address, printed in the footer of every
//                    marketing / reminder email (CAN-SPAM). Marketing mail is not sent in
//                    production until it is set.
//   EMAIL_TOKEN_SECRET       signs unsubscribe / confirm / cart-restore links (default JWT_SECRET)

import { stored } from "../shop-settings/snapshot"
import { ALERT_KINDS, type AlertKind } from "../shop-settings/definitions"
export { recipientsFor } from "./recipients"

export const EMAIL_PROVIDERS = ["local", "resend", "sendgrid", "none"] as const
export type EmailProviderName = (typeof EMAIL_PROVIDERS)[number]

export type EmailEnv = Record<string, string | undefined>

export const EMAIL_CHANNEL = "email"

export const DEFAULT_COMPLIANCE_FOOTER =
  "[21+ COMPLIANCE PLACEHOLDER - replace via EMAIL_COMPLIANCE_FOOTER] " +
  "Rapid Fire products are for adults 21 and over only. Keep out of reach of children and pets. " +
  "Licence number and required state warnings to be supplied by the owner."

export const POSTAL_ADDRESS_PLACEHOLDER =
  "[POSTAL ADDRESS PLACEHOLDER - set EMAIL_POSTAL_ADDRESS to the business's postal address]"

function fail(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

function clean(value: string | undefined): string {
  return (value ?? "").trim()
}

/**
 * Picks the email provider. Refuses to run in production without an explicit,
 * real choice ("none" is the explicit opt-out), so a forgotten variable can
 * never turn into silently dropped password resets and order emails.
 */
export function resolveEmailProvider(env: EmailEnv = process.env): EmailProviderName {
  const raw = clean(env.EMAIL_PROVIDER).toLowerCase()
  const production = env.NODE_ENV === "production"

  if (!raw) {
    if (production) {
      fail(
        "EMAIL_PROVIDER is required when NODE_ENV=production. Set it to resend or sendgrid " +
          "(with its API key and EMAIL_FROM), or to none to run without email on purpose."
      )
    }
    return "local"
  }
  if (!(EMAIL_PROVIDERS as readonly string[]).includes(raw)) {
    fail(`EMAIL_PROVIDER "${raw}" is not supported. Use one of: ${EMAIL_PROVIDERS.join(", ")}.`)
  }
  if (raw === "local" && production) {
    fail(
      "EMAIL_PROVIDER=local only writes emails to the log and cannot be used when NODE_ENV=production. " +
        "Use resend or sendgrid, or none to run without email on purpose."
    )
  }
  return raw as EmailProviderName
}

export type ProviderCredentials = { apiKey: string; from: string; replyTo?: string }

/** Credentials for a real provider. Throws a clear error when one is missing. */
export function resolveProviderCredentials(
  provider: "resend" | "sendgrid",
  env: EmailEnv = process.env
): ProviderCredentials {
  const keyName = provider === "resend" ? "RESEND_API_KEY" : "SENDGRID_API_KEY"
  const apiKey = clean(env[keyName])
  const from = clean(env.EMAIL_FROM)
  if (!apiKey) {
    fail(`EMAIL_PROVIDER=${provider} needs ${keyName}.`)
  }
  if (!from) {
    fail(`EMAIL_PROVIDER=${provider} needs EMAIL_FROM, e.g. "Rapid Fire <orders@your-verified-domain>".`)
  }
  const replyTo = clean(env.EMAIL_REPLY_TO)
  return { apiKey, from, replyTo: replyTo || undefined }
}

/**
 * The `@medusajs/medusa/notification` module entry for medusa-config.ts.
 * Throws at startup when the provider is missing or incomplete.
 */
export function buildNotificationModule(env: EmailEnv = process.env) {
  const provider = resolveEmailProvider(env)
  const channels = [EMAIL_CHANNEL]

  let entry: { resolve: string; id: string; options: Record<string, unknown> }
  if (provider === "resend") {
    const { apiKey, from, replyTo } = resolveProviderCredentials("resend", env)
    entry = {
      resolve: "./src/modules/email",
      id: "resend",
      options: { channels, api_key: apiKey, from, reply_to: replyTo },
    }
  } else if (provider === "sendgrid") {
    const { apiKey, from } = resolveProviderCredentials("sendgrid", env)
    entry = {
      resolve: "@medusajs/medusa/notification-sendgrid",
      id: "sendgrid",
      options: { channels, api_key: apiKey, from },
    }
  } else {
    // "local" logs the notification instead of sending it. "none" keeps the module
    // healthy, but the subscribers do not create notifications at all (see sendEmail).
    entry = {
      resolve: "@medusajs/medusa/notification-local",
      id: "local",
      options: { name: "Local Notification Provider", channels },
    }
  }

  return {
    resolve: "@medusajs/medusa/notification",
    options: { providers: [entry] },
  }
}

export function parseEmailList(value: string | undefined): string[] {
  const seen = new Set<string>()
  for (const part of clean(value).split(/[,;\s]+/)) {
    const email = part.trim().toLowerCase()
    if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      seen.add(email)
    }
  }
  return [...seen]
}

export type EmailRuntimeConfig = {
  provider: EmailProviderName
  production: boolean
  storefrontUrl: string
  backendUrl: string
  supportEmail: string | null
  staffRecipients: string[]
  devAllowlist: string[]
  complianceFooter: string
  /** Postal address for marketing mail footers; null until the owner supplies it. */
  postalAddress?: string | null
  /**
   * Who gets each kind of staff alert when staff set a list for it in Admin > Shop settings. A kind with no list
   * uses `staffRecipients` (the server list). Use `recipientsFor`.
   */
  alertRecipients?: Partial<Record<AlertKind, string[]>>
}


function origin(value: string | undefined, fallback: string): string {
  const v = clean(value) || fallback
  return v.replace(/\/+$/, "")
}

export function loadEmailRuntimeConfig(env: EmailEnv = process.env): EmailRuntimeConfig {
  const production = env.NODE_ENV === "production"
  // Staff may change these in Admin > Shop settings. Only the real process environment is overlaid (a caller that
  // passes its own env, such as a test, gets exactly that env), and a missing or unusable stored value changes nothing.
  const own = env === process.env
  const text = (key: string) => (own ? stored<string>(key) : undefined)
  const alertRecipients: Partial<Record<AlertKind, string[]>> = {}
  if (own) {
    for (const kind of ALERT_KINDS) {
      const list = stored<string[]>(`alerts.${kind}`)
      if (list?.length) alertRecipients[kind] = list
    }
  }
  const footerStored = text("business.compliance_footer")
  const licence = text("business.licence_number")
  let complianceFooter = footerStored || clean(env.EMAIL_COMPLIANCE_FOOTER) || DEFAULT_COMPLIANCE_FOOTER
  // The licence number is added only to text staff wrote (never to the placeholder, which must keep blocking marketing mail).
  if (licence && complianceFooter !== DEFAULT_COMPLIANCE_FOOTER && !complianceFooter.includes(licence)) {
    complianceFooter = `${complianceFooter}\nLicence number: ${licence}`
  }
  return {
    provider: resolveEmailProvider(env),
    production,
    storefrontUrl: origin(env.STOREFRONT_URL, "http://localhost:8000"),
    backendUrl: origin(env.MEDUSA_BACKEND_URL, "http://localhost:9100"),
    supportEmail: text("business.support_email") || clean(env.EMAIL_REPLY_TO) || null,
    staffRecipients: parseEmailList(env.STAFF_ALERT_EMAILS),
    ...(Object.keys(alertRecipients).length ? { alertRecipients } : {}),
    devAllowlist: clean(env.EMAIL_DEV_ALLOWLIST)
      .split(/[,;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    complianceFooter,
    postalAddress: text("business.postal_address") || clean(env.EMAIL_POSTAL_ADDRESS).replace(/\s+/g, " ") || null,
  }
}

/**
 * Lower-environment send gate. Outside production a REAL provider only mails
 * allow-listed recipients, so a copy of the production database cannot email
 * real customers by accident. Production, "local" and "none" are not gated here.
 */
export function isRecipientAllowed(
  to: string,
  config: Pick<EmailRuntimeConfig, "provider" | "production" | "devAllowlist">
): boolean {
  if (config.production) {
    return true
  }
  if (config.provider !== "resend" && config.provider !== "sendgrid") {
    return true
  }
  const email = to.trim().toLowerCase()
  return config.devAllowlist.some((entry) =>
    entry.startsWith("@") ? email.endsWith(entry) : email === entry
  )
}
