// Pure rules for non-transactional email: who may receive it, how addresses are normalised and masked.
// The only import is a constant, so the unit tests and the admin routes share one definition.
import { DEFAULT_COMPLIANCE_FOOTER } from "./config"

export type PreferenceState = {
  marketing: "none" | "pending" | "confirmed"
  cart_reminders: boolean
  /** Back-in-stock notices the customer asked for (on by default). */
  stock_alerts?: boolean
  /** Reorder reminders (on by default, only ever sent to confirmed subscribers). */
  reorder_reminders?: boolean
}

/**
 * What a non-transactional message is:
 *  reminder          abandoned-checkout reminder (opt-out; optionally only for confirmed subscribers)
 *  welcome_offer     the welcome email WITH a promotion code (opt-out)
 *  marketing         newsletters, anything promotional (confirmed double opt-in only)
 *  requested_notice  a notice the customer asked for: back in stock, and the confirmation of that request
 *                    (no marketing consent needed, but suppression still wins and the stock-alert switch is honoured)
 *  reorder_reminder  "running low?" reminder (marketing: confirmed consent, and the reorder switch on)
 * Order, payment, account and shipping email is transactional and never goes through these rules.
 */
export type MarketingKind = "reminder" | "welcome_offer" | "marketing" | "requested_notice" | "reorder_reminder"

export type Eligibility =
  | { ok: true }
  | {
      ok: false
      reason:
        | "suppressed"
        | "reminders_off"
        | "no_marketing_consent"
        | "invalid_email"
        | "alerts_off"
        | "reorder_off"
    }

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Trim and lower-case; null when it is not an address. */
export function normaliseEmail(value: unknown): string | null {
  if (typeof value !== "string") {
    return null
  }
  const email = value.trim().toLowerCase()
  return email.length <= 254 && EMAIL_SHAPE.test(email) ? email : null
}

/** "j***@e***.com": enough to recognise your own address, not enough to read someone else's. */
export function maskEmail(value: string | null | undefined): string {
  const email = normaliseEmail(value ?? "")
  if (!email) {
    return "unknown"
  }
  const [local, domain] = email.split("@")
  const dot = domain.lastIndexOf(".")
  const host = dot > 0 ? domain.slice(0, dot) : domain
  const tld = dot > 0 ? domain.slice(dot) : ""
  return `${local.slice(0, 1)}***@${host.slice(0, 1)}***${tld}`
}

/**
 * May this address get this kind of message right now?
 * The suppression list wins over every preference, for every kind.
 */
export function decideEligibility(input: {
  kind: MarketingKind
  email: string | null
  suppressed: boolean
  preference: PreferenceState | null
  requireOptInForReminders?: boolean
}): Eligibility {
  if (!input.email) {
    return { ok: false, reason: "invalid_email" }
  }
  if (input.suppressed) {
    return { ok: false, reason: "suppressed" }
  }
  const consent = input.preference?.marketing === "confirmed"
  switch (input.kind) {
    case "marketing":
      return consent ? { ok: true } : { ok: false, reason: "no_marketing_consent" }
    case "requested_notice":
      if (input.preference && input.preference.stock_alerts === false) {
        return { ok: false, reason: "alerts_off" }
      }
      return { ok: true }
    case "reorder_reminder":
      if (!consent) {
        return { ok: false, reason: "no_marketing_consent" }
      }
      if (input.preference && input.preference.reorder_reminders === false) {
        return { ok: false, reason: "reorder_off" }
      }
      return { ok: true }
    case "reminder":
      if (input.preference && input.preference.cart_reminders === false) {
        return { ok: false, reason: "reminders_off" }
      }
      if (input.requireOptInForReminders && !consent) {
        return { ok: false, reason: "no_marketing_consent" }
      }
      return { ok: true }
    case "welcome_offer":
      return { ok: true }
  }
}

/**
 * Marketing mail needs the business's postal address (CAN-SPAM) and, in California, the licence number and required
 * statements (BPC 26151), which live in the compliance footer. In production it is not sent while either is missing:
 * no postal address, or the footer is still the placeholder text. Elsewhere the footer carries visible placeholders.
 */
export function marketingSendBlockers(config: {
  production: boolean
  postalAddress?: string | null
  complianceFooter?: string | null
}): string[] {
  if (!config.production) {
    return []
  }
  const out: string[] = []
  if (!config.postalAddress) {
    out.push("EMAIL_POSTAL_ADDRESS is not set")
  }
  if (!config.complianceFooter || config.complianceFooter === DEFAULT_COMPLIANCE_FOOTER) {
    out.push("EMAIL_COMPLIANCE_FOOTER is still the placeholder (licence number and required statements)")
  }
  return out
}

/** First blocker as a message, or null. */
export function marketingSendBlocker(config: Parameters<typeof marketingSendBlockers>[0]): string | null {
  return marketingSendBlockers(config)[0] ?? null
}
