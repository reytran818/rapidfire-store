import { TIMING_NOTE } from "./timing"
// The ONE typed definition of every business setting staff may change in Admin > Shop settings.
// Pure data and validation (no Medusa imports), unit tested. A key that is not in SETTINGS cannot be stored,
// read or saved: there is no "save any key". The value that applies is: stored value, else the server value
// (the environment variable the code read before this page existed), else the default here.
//
// Stays OUT of this list on purpose (never in the admin, shown only as "set on the server: yes / no"):
// passwords, API keys and secrets, web addresses of services, wallet addresses and the Cash App tag (whoever changes
// them redirects customers' money), sign-in protection limits, the duty to have a real mail service in production,
// and the data-deletion switches. See SERVER_ONLY below.

export const SETTING_GROUPS = ["business", "alerts", "emails", "orders", "dashboard", "photos"] as const
export type SettingGroup = (typeof SETTING_GROUPS)[number]

export type SettingKind = "email_copy" | "boolean" | "integer" | "number" | "text" | "email" | "email_list" | "enum_list"

export type SettingDef = {
  key: string
  group: SettingGroup
  kind: SettingKind
  label: string
  help: string
  /** The value when nothing is stored and no server value exists. */
  default: unknown
  /** Server variable read before this page existed (used when nothing is stored). Never a secret. */
  env?: string
  limits?: { min?: number; max?: number; maxLength?: number; maxItems?: number; options?: readonly string[] }
  /** Permission needed to change it (the gate also checks the route). Owner only by default. */
  permission: "settings.edit"
  /** Where the code reads it. */
  usedBy: string
  /** A multi-line text field in the admin. */
  multiline?: boolean
  /** When a change reaches orders or customers already waiting: the rule, shown in the admin. */
  appliesNote?: string
}

export const ALERT_KINDS = ["new_order", "action_needed", "security", "low_stock", "buying_brief", "compliance"] as const
export type AlertKind = (typeof ALERT_KINDS)[number]

// The ids are the storefront's own (modules/account/components/overview/dashboard.ts), in its default order.
export const DASHBOARD_BLOCKS = [
  { id: "current", label: "Current order", locked: true },
  { id: "buyAgain", label: "Buy it again", locked: false },
  { id: "recent", label: "Recent orders", locked: false },
  { id: "guestNote", label: "Note about guest orders", locked: false },
  { id: "credit", label: "Store credit and rewards", locked: false },
  { id: "refer", label: "Refer a friend (only while referrals and rewards are on)", locked: false },
  { id: "suggestions", label: "Picked for you", locked: false },
  { id: "viewed", label: "Recently viewed", locked: false },
] as const
export type DashboardBlockId = (typeof DASHBOARD_BLOCKS)[number]["id"]

const S = "settings.edit" as const

const alert = (kind: AlertKind, label: string, help: string, usedBy: string): SettingDef => ({
  key: `alerts.${kind}`,
  group: "alerts",
  kind: "email_list",
  label,
  help: `${help} Leave it unset to use the server list (STAFF_ALERT_EMAILS).`,
  default: [],
  env: "STAFF_ALERT_EMAILS",
  limits: { maxItems: 10, maxLength: 120 },
  permission: S,
  usedBy,
})

export type EmailCatalogEntry = {
  id: string
  label: string
  audience: "customer" | "staff"
  when: string
  /** "own": a switch on this page. "page": switched on and off on another admin page. null: never switchable. */
  optional: null | { kind: "own"; key: string } | { kind: "page"; page: string; path: string }
  /** Wording (subject and opening line) can be changed. Only customer emails rendered through renderTemplate. */
  editable: boolean
  /** The placeholders staff may write in wording, as {name}. */
  placeholders: readonly string[]
}

const STORE = ["store_name"] as const
const ORDER = ["store_name", "order_number"] as const

export const EMAIL_CATALOG: readonly EmailCatalogEntry[] = [
  { id: "order-confirmation", label: "Order confirmed", audience: "customer", when: "Right after an order is placed.", optional: null, editable: true, placeholders: ORDER },
  { id: "payment-received", label: "Payment received", audience: "customer", when: "When staff confirm a payment made after the order.", optional: null, editable: true, placeholders: ORDER },
  { id: "order-shipped", label: "Order on its way", audience: "customer", when: "When a package is shipped or goes out for delivery.", optional: null, editable: true, placeholders: ORDER },
  { id: "order-delivered", label: "Order delivered", audience: "customer", when: "When staff mark a package delivered.", optional: { kind: "own", key: "emails.delivered_enabled" }, editable: true, placeholders: ORDER },
  { id: "order-cancelled", label: "Order cancelled", audience: "customer", when: "When an order is cancelled.", optional: null, editable: true, placeholders: ORDER },
  { id: "order-refunded", label: "Refund issued", audience: "customer", when: "When a refund is recorded.", optional: null, editable: true, placeholders: ORDER },
  { id: "cashapp-payment-reminder", label: "Cash App payment reminder", audience: "customer", when: "Before an unpaid Cash App order is cancelled.", optional: { kind: "page", page: "Email settings (Cash App reminder)", path: "/abandoned-carts" }, editable: true, placeholders: ORDER },
  { id: "password-reset", label: "Password reset", audience: "customer", when: "When a customer asks to reset a password.", optional: null, editable: true, placeholders: STORE },
  { id: "claim-your-account", label: "Claim your account", audience: "customer", when: "To imported customers who never set a password.", optional: null, editable: true, placeholders: STORE },
  { id: "verify-email", label: "Verify your email", audience: "customer", when: "When email verification is switched on (it is off).", optional: null, editable: true, placeholders: STORE },
  { id: "welcome", label: "Welcome", audience: "customer", when: "After a customer creates an account.", optional: { kind: "page", page: "Abandoned carts and email settings", path: "/abandoned-carts" }, editable: true, placeholders: STORE },
  { id: "marketing-confirm", label: "Confirm marketing emails", audience: "customer", when: "When a customer asks to get news and offers.", optional: null, editable: true, placeholders: STORE },
  { id: "abandoned-cart-1", label: "Cart reminder 1", audience: "customer", when: "A day after a cart was left (off until switched on).", optional: { kind: "page", page: "Abandoned carts", path: "/abandoned-carts" }, editable: true, placeholders: STORE },
  { id: "abandoned-cart-2", label: "Cart reminder 2", audience: "customer", when: "Three days after a cart was left.", optional: { kind: "page", page: "Abandoned carts", path: "/abandoned-carts" }, editable: true, placeholders: STORE },
  { id: "back-in-stock", label: "Back in stock", audience: "customer", when: "When a size a customer asked about is available again.", optional: { kind: "own", key: "emails.back_in_stock_enabled" }, editable: true, placeholders: STORE },
  { id: "stock-alert-confirm", label: "Confirm a back-in-stock request", audience: "customer", when: "When someone asks to be told about a size.", optional: null, editable: true, placeholders: STORE },
  { id: "reorder-reminder", label: "Reorder reminder", audience: "customer", when: "To confirmed subscribers who buy a product regularly (off).", optional: { kind: "page", page: "Abandoned carts and email settings", path: "/abandoned-carts" }, editable: true, placeholders: STORE },
  { id: "store-news", label: "Store news", audience: "customer", when: "Only when staff send a campaign.", optional: { kind: "page", page: "Email campaigns", path: "/email-campaigns" }, editable: false, placeholders: STORE },
  { id: "staff-new-order", label: "New order (staff)", audience: "staff", when: "When an order is placed.", optional: null, editable: false, placeholders: [] },
  { id: "staff-action-required", label: "Action needed (staff)", audience: "staff", when: "When a payment, stock pool or delivery needs a person.", optional: null, editable: false, placeholders: [] },
  { id: "staff-alert-digest", label: "Alert digest (staff)", audience: "staff", when: "When many alerts arrive in an hour.", optional: null, editable: false, placeholders: [] },
]

/** Wording limits: plain text only, the placeholders listed for the template, nothing else in braces. */
export const COPY_LIMITS = { subject: 120, intro: 300 } as const
export const emailCopyKey = (id: string) => `emails.copy.${id}`

const EMAIL_COPY_DEFS: SettingDef[] = EMAIL_CATALOG.filter((e) => e.editable).map((e) => ({
  key: emailCopyKey(e.id),
  group: "emails" as const,
  kind: "email_copy" as const,
  label: `${e.label}: subject and opening line`,
  help: `Placeholders you may use: ${e.placeholders.map((p) => `{${p}}`).join(", ")}. Plain text only.`,
  default: {},
  limits: { maxLength: COPY_LIMITS.intro },
  permission: S,
  usedBy: `${e.id} email`,
}))

export const SETTINGS: readonly SettingDef[] = [
  // 1. Business details
  { key: "business.support_email", group: "business", kind: "email", label: "Support address and reply-to", help: "Customers can answer emails here. Shown in emails and on the Help page.", default: "", env: "EMAIL_REPLY_TO", limits: { maxLength: 120 }, permission: S, usedBy: "every email (reply-to and support line)" },
  { key: "business.postal_address", group: "business", kind: "text", label: "Postal address", help: "Printed in the footer of every marketing and reminder email. Marketing email is held back until it is set.", default: "", env: "EMAIL_POSTAL_ADDRESS", limits: { maxLength: 300 }, permission: S, usedBy: "marketing and reminder email footers, the marketing block" },
  { key: "business.licence_number", group: "business", kind: "text", label: "Licence number", help: "Printed with the 21+ footer text when it does not already contain it.", default: "", limits: { maxLength: 60 }, permission: S, usedBy: "email footer" },
  { key: "business.compliance_footer", group: "business", kind: "text", label: "21+ footer text", help: "The required statements at the bottom of every email. Marketing email is held back while this is still the placeholder.", default: "", env: "EMAIL_COMPLIANCE_FOOTER", limits: { maxLength: 1000 }, multiline: true, permission: S, usedBy: "email footer, marketing block" },
  { key: "business.contact_phone", group: "business", kind: "text", label: "Phone (calls)", help: "A US number such as +14155550100.", default: "", limits: { maxLength: 30 }, permission: S, usedBy: "shop footer, Help and About pages" },
  { key: "business.contact_sms", group: "business", kind: "text", label: "Phone (text messages)", help: "A US number such as +14155550100.", default: "", limits: { maxLength: 30 }, permission: S, usedBy: "shop footer, Help and About pages" },
  { key: "business.contact_email", group: "business", kind: "email", label: "Contact email shown on the shop", help: "Shown in the footer and on Help.", default: "", limits: { maxLength: 120 }, permission: S, usedBy: "shop footer, Help and About pages" },
  { key: "business.contact_telegram", group: "business", kind: "text", label: "Telegram username", help: "5 to 32 letters, digits or underscores.", default: "", limits: { maxLength: 33 }, permission: S, usedBy: "shop footer, Help and About pages" },
  { key: "business.contact_whatsapp", group: "business", kind: "text", label: "WhatsApp number", help: "A number such as +14155550100.", default: "", limits: { maxLength: 30 }, permission: S, usedBy: "shop footer, Help and About pages" },
  { key: "business.contact_signal", group: "business", kind: "text", label: "Signal link", help: "A link that starts with https://signal.me/#", default: "", limits: { maxLength: 220 }, permission: S, usedBy: "shop footer, Help and About pages" },
  { key: "business.contact_hours", group: "business", kind: "text", label: "Opening hours", help: "Plain text, for example: Mon to Fri, 11 to 8 PT.", default: "", limits: { maxLength: 120 }, permission: S, usedBy: "shop footer, Help and About pages" },

  // 2. Staff alerts
  alert("new_order", "New order alerts", "Who is told when an order is placed.", "order placed alert"),
  alert("action_needed", "Action needed alerts", "Who is told when a payment, stock pool or delivery needs a person.", "paid-cart, crypto, stock pool and delivery alerts"),
  alert("security", "Security alerts", "Who is told about failed sign-ins, new owners and managers, big money actions and changes to these lists. A change to a list is always also sent to the old list.", "staff security alerts"),
  alert("low_stock", "Low stock digest", "Who gets the daily low-stock list.", "low-stock digest"),
  alert("buying_brief", "Weekly buying brief", "Who gets the Monday buying brief.", "buying brief"),
  alert("compliance", "Deadline reminders", "Who gets the Monday reminder of filing and licence dates.", "compliance reminder"),
  { key: "alerts.money_threshold", group: "alerts", kind: "number", label: "Money amount that raises an alert (dollars)", help: "A staff money action at or above this amount emails the security list. 0 turns it off.", default: 500, env: "STAFF_MONEY_ALERT_THRESHOLD", limits: { min: 0, max: 1_000_000 }, permission: S, usedBy: "staff money-action alert" },
  { key: "alerts.low_stock_enabled", group: "alerts", kind: "boolean", label: "Daily low-stock digest", help: "Off sends no digest. The Low stock page and its counts keep working.", default: true, env: "LOW_STOCK_DIGEST", permission: S, usedBy: "low-stock digest job and the Low stock page" },
  { key: "alerts.low_stock_hour", group: "alerts", kind: "integer", label: "Low-stock digest hour (Los Angeles, 0 to 23)", help: "The digest goes out from this hour each day.", default: 8, env: "LOW_STOCK_DIGEST_HOUR", limits: { min: 0, max: 23 }, permission: S, usedBy: "low-stock digest job" },

  // 3. Emails (switches that have no page of their own, wording)
  { key: "emails.back_in_stock_enabled", group: "emails", kind: "boolean", label: "Back-in-stock emails", help: "Off keeps every request waiting and sends nothing.", default: true, permission: S, usedBy: "back-in-stock sender" },
  { key: "emails.delivered_enabled", group: "emails", kind: "boolean", label: "Delivered emails", help: "Off sends no email when staff mark an order delivered.", default: true, permission: S, usedBy: "order delivered email" },
  // Wording is stored per template as `emails.copy.<template>` (see email-copy.ts): one object per template.

  // 4. Order rules
  { key: "orders.cashapp_auto_cancel_hours", group: "orders", kind: "integer", label: "Cancel an unpaid Cash App order after (hours)", help: "Counted from the moment the order was placed. An order is never cancelled sooner than the time it was told, so after a shorter value is saved, orders already waiting keep their longer time, and the remembered longer time stays for up to 31 days.", default: 48, env: "CASHAPP_AUTO_CANCEL_HOURS", limits: { min: 1, max: 720 }, permission: S, usedBy: "Cash App auto-cancel, payment page, reminder", appliesNote: "Orders already waiting are never cancelled sooner than the time they were told: a shorter value applies to new orders only, a longer value applies to waiting orders too." },
  { key: "orders.cashapp_reported_grace_hours", group: "orders", kind: "integer", label: "Extra hours when the customer says they paid", help: "Gives staff time to match the payment first.", default: 24, env: "CASHAPP_REPORTED_GRACE_HOURS", limits: { min: 0, max: 720 }, permission: S, usedBy: "Cash App auto-cancel, payment page", appliesNote: "Same rule: a shorter value applies to new orders only, a longer value applies to waiting orders too." },
  { key: "orders.cashapp_max_open_unpaid", group: "orders", kind: "integer", label: "Open unpaid Cash App orders one buyer may hold", help: "Counted per email, per account and per address. 0 turns the limit off.", default: 2, env: "CASHAPP_MAX_OPEN_UNPAID", limits: { min: 0, max: 100 }, permission: S, usedBy: "checkout guard", appliesNote: "Applies to the next checkout only. Orders already placed are never cancelled by a lower limit." },
  { key: "orders.minimum_order", group: "orders", kind: "number", label: "Minimum order (dollars, before shipping)", help: "The lowest total of the items in a cart (before discount codes, before shipping) that can check out. 0 turns it off. The cart and the checkout use this same number, and the server refuses a lower cart.", default: 0, env: "NEXT_PUBLIC_ORDER_MINIMUM", limits: { min: 0, max: 10_000 }, permission: S, usedBy: "cart page, checkout, Help page, and the checkout rules on the server", appliesNote: `${TIMING_NOTE} In between, a shopper below a raised minimum is told at checkout. Orders already placed and carts already paid for are never refused.` },
  { key: "orders.new_product_days", group: "orders", kind: "integer", label: "A product counts as New for (days)", help: "Counted from the day it was listed. Used by the New rail, its count and the New filter.", default: 30, env: "NEW_PRODUCT_WINDOW_DAYS", limits: { min: 1, max: 365 }, permission: S, usedBy: "storefront New rail and filter", appliesNote: `Applies to every product at once. ${TIMING_NOTE}` },

  // 5. Customer dashboard
  { key: "dashboard.blocks", group: "dashboard", kind: "enum_list", label: "Order of the blocks on the customer dashboard", help: "The current order is always first and always on. A block the shop adds later shows at its usual place until you move or hide it.", default: DASHBOARD_BLOCKS.map((b) => b.id), limits: { options: DASHBOARD_BLOCKS.map((b) => b.id) }, permission: S, usedBy: "account dashboard" },
  { key: "dashboard.hidden", group: "dashboard", kind: "enum_list", label: "Blocks switched off on the customer dashboard", help: "Only a block listed here is hidden. Blocks that are in neither list show.", default: [], limits: { options: DASHBOARD_BLOCKS.map((b) => b.id) }, permission: S, usedBy: "account dashboard" },

  // 6. Photos
  { key: "photos.web_ready", group: "photos", kind: "boolean", label: "Make uploaded photos web-ready", help: "Photos staff upload are turned upright, stripped of camera and location data, resized to at most 2560 px wide and saved as WEBP. Turn off to store them exactly as uploaded.", default: true, permission: S, usedBy: "admin uploads" },
  ...EMAIL_COPY_DEFS,
]

const BY_KEY = new Map(SETTINGS.map((d) => [d.key, d]))
export const settingDef = (key: string): SettingDef | undefined => BY_KEY.get(key)
export const keysOfGroup = (group: SettingGroup): SettingDef[] => SETTINGS.filter((d) => d.group === group)

/** What stays on the server and why. The page shows these as "set on the server: yes / no", never the value. */
export type ServerOnly = { name: string; why: string; /** Variable names, or a prefix ending in * */ check: readonly string[] }
export const SERVER_ONLY: readonly ServerOnly[] = [
  { name: "Crypto payment timing (CRYPTO_*)", why: "How long a quote lasts, the grace for a late payment and the confirmation counts decide when money counts as received. Each change needs the exact-amount checks to stay consistent with the chain, so it is set with the wallets, not from a page.", check: ["CRYPTO_QUOTE_TTL_MINUTES", "CRYPTO_LATE_PAYMENT_GRACE_MINUTES", "CRYPTO_COMPLETION_MAX_ATTEMPTS"] },
  { name: "Activity log and visitor data retention (days)", why: "These decide how long records of staff actions and visitors are kept. They are a privacy and audit commitment that counsel sets, and a shorter value deletes data for good, so they are changed on the server on purpose.", check: ["VISITOR_EVENT_RETENTION_DAYS", "STAFF_AUDIT_RETENTION_DAYS"] },
  { name: "Email service (EMAIL_PROVIDER, EMAIL_FROM)", why: "A real mail service is required in production; a forgotten value must stop the server, not silently drop password resets.", check: ["EMAIL_PROVIDER", "EMAIL_FROM"] },
  { name: "Email service key", why: "Secret key.", check: ["RESEND_API_KEY", "SENDGRID_API_KEY"] },
  { name: "Cash App tag", why: "Whoever changes it redirects customers' money.", check: ["CASHAPP_CASHTAG"] },
  { name: "Crypto wallets and explorers", why: "Wallet addresses redirect money; the crypto switch is an owner decision.", check: ["CRYPTO_*"] },
  { name: "Card gateway (OctoSwitch)", why: "Gateway keys and service web addresses.", check: ["OCTOPAY_*"] },
  { name: "Signing secrets", why: "They sign sessions, 21+ records and links.", check: ["JWT_SECRET", "COOKIE_SECRET", "AGE_VERIFICATION_SECRET", "EMAIL_TOKEN_SECRET", "VISITOR_HASH_SECRET", "SHIPPING_ACCOUNTS_MATCH_KEY"] },
  { name: "Database, Redis, file storage and web addresses", why: "Web addresses and credentials of services.", check: ["DATABASE_URL", "REDIS_URL", "STOREFRONT_URL", "MEDUSA_BACKEND_URL", "S3_*", "FILE_PROVIDER"] },
  { name: "AI key and spending caps", why: "Secret key and spending limits.", check: ["ANTHROPIC_API_KEY", "AI_*"] },
  { name: "Data deletion and export switches", why: "Data-deletion switches stay with the server and counsel.", check: ["DATA_REQUEST_DELETE_ENABLED", "DATA_REQUEST_EXPORT_ENABLED"] },
  { name: "Sign-in and search protection limits", why: "Abuse protection limits.", check: ["STAFF_LOGIN_FAILURE_LIMIT", "STAFF_LOGIN_FAILURE_WINDOW_MINUTES", "SMART_SEARCH_*"] },
  { name: "Tracking, consent mode and security headers", why: "Privacy and consent choices need counsel and a rebuild.", check: ["TRACKING_ENABLED", "CONSENT_MODE", "CSP_MODE"] },
  { name: "Test payment provider", why: "A test provider must never be switchable from a page.", check: ["ALLOW_TEST_PAYMENT_PROVIDER"] },
]

/** yes / no for each server-only item, never the value. */
export function serverOnlyStatus(env: Record<string, string | undefined>) {
  return SERVER_ONLY.map((item) => ({
    name: item.name,
    why: item.why,
    set: item.check.some((n) => (n.endsWith("*") ? Object.keys(env).some((k) => k.startsWith(n.slice(0, -1)) && Boolean(env[k]?.trim())) : Boolean(env[n]?.trim()))),
  }))
}

export type ValidationResult = { ok: true; value: unknown } | { ok: false; error: string }

const EMAIL_RE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[A-Za-z]{2,}$/
// No control characters, no angle brackets: staff text is always plain text and escaped where shown.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/
const MARKUP = /[<>]/

/** Plain text a customer may read: no markup, no control characters, whitespace tidied. */
export function cleanPlainText(raw: string, multiline: boolean): string {
  const text = raw.replace(/\r\n?/g, "\n")
  return (multiline ? text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n") : text.replace(/\s+/g, " ")).trim()
}

export function validateValue(def: SettingDef, input: unknown): ValidationResult {
  const l = def.limits ?? {}
  const fail = (error: string): ValidationResult => ({ ok: false, error: `${def.label}: ${error}` })
  switch (def.kind) {
    case "email_copy": {
      const id = def.key.slice("emails.copy.".length)
      const entry = EMAIL_CATALOG.find((e) => e.id === id)
      if (!entry || typeof input !== "object" || input === null || Array.isArray(input)) return fail("must be a subject and an opening line")
      const out: { subject?: string; intro?: string } = {}
      for (const [name, raw] of Object.entries(input as Record<string, unknown>)) {
        if (name !== "subject" && name !== "intro") return fail(`"${name.slice(0, 20)}" is not a field of this email`)
        if (typeof raw !== "string") return fail(`${name} must be text`)
        const text = cleanPlainText(raw, false)
        if (!text) continue
        if (CONTROL.test(text) || MARKUP.test(text)) return fail(`${name} must be plain text without < or >`)
        if (text.length > COPY_LIMITS[name]) return fail(`${name} is longer than ${COPY_LIMITS[name]} characters`)
        const bad = unknownPlaceholders(text, entry.placeholders)
        if (bad.length) return fail(`${name} uses {${bad[0]}}, which is not allowed here (allowed: ${entry.placeholders.map((p) => `{${p}}`).join(", ") || "none"})`)
        out[name] = text
      }
      return { ok: true, value: out }
    }
    case "boolean":
      return typeof input === "boolean" ? { ok: true, value: input } : fail("must be on or off")
    case "integer":
    case "number": {
      if (typeof input !== "number" || !Number.isFinite(input)) return fail("must be a number")
      if (def.kind === "integer" && !Number.isInteger(input)) return fail("must be a whole number")
      const value = def.kind === "number" ? Math.round(input * 100) / 100 : input
      if (l.min !== undefined && value < l.min) return fail(`must be at least ${l.min}`)
      if (l.max !== undefined && value > l.max) return fail(`must be at most ${l.max}`)
      return { ok: true, value }
    }
    case "text":
    case "email": {
      if (typeof input !== "string") return fail("must be text")
      if (CONTROL.test(input.replace(/\n/g, ""))) return fail("contains characters that cannot be shown")
      if (MARKUP.test(input)) return fail("cannot contain < or >")
      const value = cleanPlainText(input, Boolean(def.multiline))
      if (l.maxLength !== undefined && value.length > l.maxLength) return fail(`is longer than ${l.maxLength} characters`)
      if (def.kind === "email" && value && !EMAIL_RE.test(value)) return fail("is not a real email address")
      const shape = textShape(def.key, value)
      if (shape) return fail(shape)
      return { ok: true, value }
    }
    case "email_list": {
      if (!Array.isArray(input)) return fail("must be a list of addresses")
      const seen = new Set<string>()
      for (const item of input) {
        if (typeof item !== "string") return fail("must be a list of addresses")
        const email = item.trim().toLowerCase()
        if (!email) continue
        if (email.length > (l.maxLength ?? 120) || !EMAIL_RE.test(email)) return fail(`"${email.slice(0, 40)}" is not a real email address`)
        seen.add(email)
      }
      if (seen.size === 0) return fail("needs at least one address (use Reset to go back to the server list)")
      if (l.maxItems !== undefined && seen.size > l.maxItems) return fail(`has more than ${l.maxItems} addresses`)
      return { ok: true, value: [...seen] }
    }
    case "enum_list": {
      if (!Array.isArray(input) || input.some((v) => typeof v !== "string")) return fail("must be a list")
      const options = l.options ?? []
      const list = [...new Set(input as string[])]
      if (list.some((v) => !options.includes(v))) return fail("holds an unknown item")
      return { ok: true, value: list }
    }
  }
}

/** Per-key shape rules for the contact channels (the same rules the shop applies before it shows one). */
function textShape(key: string, value: string): string | null {
  if (!value) return null
  const digits = (v: string) => /^\+?\d{10,15}$/.test(v.replace(/[^\d+]/g, ""))
  switch (key) {
    case "business.contact_phone":
    case "business.contact_sms":
    case "business.contact_whatsapp":
      return digits(value) ? null : "must be a phone number with 10 to 15 digits"
    case "business.contact_telegram":
      return /^@?[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value) ? null : "must be 5 to 32 letters, digits or underscores"
    case "business.contact_signal":
      return /^https:\/\/signal\.me\/#[A-Za-z0-9/_+=.%-]{3,200}$/.test(value) ? null : "must be a link that starts with https://signal.me/#"
    default:
      return null
  }
}

/**
 * Which dashboard blocks show and in which order. SAME rule in the storefront (`dashboardBlocksFrom`): staff store the
 * order they arranged and the blocks they turned OFF. A default block that is in neither list (one added to the shop
 * after staff saved) shows at its default place: right after the nearest block before it that is shown, or first.
 */
export function resolveDashboardBlocks(defaults: readonly string[], order: readonly string[], hidden: readonly string[]): string[] {
  const off = new Set(hidden)
  const shown: string[] = []
  for (const id of order) if (id !== "current" && defaults.includes(id) && !off.has(id) && !shown.includes(id)) shown.push(id)
  const placed = new Set(order)
  defaults.forEach((id, index) => {
    if (id === "current" || placed.has(id) || off.has(id)) return
    let at = 0
    for (let before = index - 1; before >= 0; before--) {
      const found = shown.indexOf(defaults[before])
      if (found >= 0) { at = found + 1; break }
    }
    shown.splice(at, 0, id)
  })
  return ["current", ...shown]
}

/** Dashboard blocks: the current order is always first and always on, whatever was sent. */
export function normaliseDashboardBlocks(list: readonly string[]): DashboardBlockId[] {
  const rest = list.filter((id) => id !== "current") as DashboardBlockId[]
  return ["current", ...rest]
}

/** Names inside {braces} that are not in the allowed list (a stray brace is also refused). */
export function unknownPlaceholders(text: string, allowed: readonly string[]): string[] {
  const bad: string[] = []
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) if (!allowed.includes(m[1])) bad.push(m[1].slice(0, 30))
  if (!bad.length && /[{}]/.test(text.replace(/\{[^{}]*\}/g, ""))) bad.push("{")
  return bad
}

/** Fills the allowed placeholders. Values are plain text; the layout escapes them when it draws. */
export function fillPlaceholders(text: string, values: Record<string, string>): string {
  return text.replace(/\{([^{}]*)\}/g, (_, name: string) => values[name] ?? "")
}
