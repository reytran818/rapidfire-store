import { z } from "@medusajs/framework/zod"

// Validation and sanitising of a batch of tracking events. Everything that
// reaches the database goes through here: sizes are capped, ids must look like
// ids, paths lose their query string, and fields that do not belong to an event
// type are dropped. A browser can send only the client event types; `login` and
// `signup` are written by the server (see link.ts).

export const CLIENT_EVENT_TYPES = [
  // Commerce events the ad pixels also receive (docs/analytics/events.md).
  "page_view",
  "view_item_list",
  "select_item",
  "product_view",
  "search",
  "add_to_cart",
  "remove_from_cart",
  "view_cart",
  "begin_checkout",
  "add_shipping_info",
  "add_payment_info",
  "purchase",
  "view_promotion",
  "select_promotion",
  "lead",
  "contact",
  // First-party only.
  "age_gate",
  "address_set",
  "product_sheet_open",
  "size_pick",
  "filter_used",
  "sort_used",
  "cart_open",
  "quantity_change",
  "promo_code",
  "checkout_step",
  "payment_method",
  "order_error",
  "share",
  "recent_search",
  "tab_bar",
  "scroll_depth",
] as const

/** Written by the server only (a browser batch can never carry them). */
export const SERVER_EVENT_TYPES = ["login", "signup", "device_location"] as const
export const ALL_EVENT_TYPES = [...CLIENT_EVENT_TYPES, ...SERVER_EVENT_TYPES] as const
export type ClientEventType = (typeof CLIENT_EVENT_TYPES)[number]

export const MAX_EVENTS_PER_BATCH = 25
export const MAX_EVENT_AGE_MS = 10 * 60_000

export const VISITOR_KEY = /^[a-f0-9]{32}$/
const SESSION_ID = /^[A-Za-z0-9_-]{8,40}$/
const FINGERPRINT_ID = /^[A-Za-z0-9_-]{8,64}$/
const EVENT_KEY = /^[A-Za-z0-9_-]{6,40}$/
const CATALOG_ID = /^[A-Za-z0-9_-]{3,80}$/

const text = (max: number) => z.string().max(max)

const EventSchema = z.object({
  type: z.enum(CLIENT_EVENT_TYPES),
  path: text(400),
  t: z.number().int().min(0).max(24 * 3_600_000).optional(),
  eid: text(40).optional(),
  landing: z.boolean().optional(),
  product_id: text(80).optional(),
  variant_id: text(80).optional(),
  order_id: text(80).optional(),
  quantity: z.number().int().min(1).max(99).optional(),
  results: z.number().int().min(0).max(100_000).optional(),
  // Small, typed parameters; each event type keeps only its own keys (EVENT_PARAMS).
  p: z
    .record(z.string(), z.union([z.string().max(80), z.number(), z.boolean()]))
    .refine((o) => Object.keys(o).length <= 8)
    .optional(),
})

const AttributionSchema = z.object({
  utm_source: text(200).optional(),
  utm_medium: text(200).optional(),
  utm_campaign: text(200).optional(),
  utm_term: text(200).optional(),
  utm_content: text(200).optional(),
  referrer: text(500).optional(),
  landing: text(400).optional(),
})

export const BatchSchema = z.object({
  v: z.literal(1),
  vid: text(64),
  sid: text(64).optional(),
  fp: text(100).optional(),
  attr: AttributionSchema.optional(),
  events: z.array(EventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
})

export type Attribution = {
  utm_source: string | null
  utm_medium: string | null
  utm_campaign: string | null
  utm_term: string | null
  utm_content: string | null
  referrer_host: string | null
  landing_path: string | null
}

export type CleanEvent = {
  type: ClientEventType
  path: string | null
  offset_ms: number
  event_key: string | null
  landing: boolean
  product_id: string | null
  variant_id: string | null
  order_id: string | null
  quantity: number | null
  detail: string | null
  /** Whitelisted, typed parameters for this event type (never free text a shopper typed). */
  params: Record<string, string | number | boolean> | null
}

export type CleanBatch = {
  visitor_id: string
  session_id: string | null
  fingerprint_id: string | null
  attribution: Attribution | null
  events: CleanEvent[]
}

export type ParseResult = { ok: true; batch: CleanBatch } | { ok: false; reason: string }

/**
 * A long opaque segment (a reset, verification or share token): 24+ URL-safe characters that are not a
 * lower-case kebab-case product handle ("cannabiotix-98-octane-35g").
 */
export function looksLikeToken(seg: string): boolean {
  return seg.length >= 24 && /^[A-Za-z0-9_-]+$/.test(seg) && !/^[a-z0-9]+(-[a-z0-9]+)+$/.test(seg)
}

/** A pathname only: leading slash, no query or fragment, no control characters, no address-like segment. */
export function cleanPath(raw: string | undefined | null): string | null {
  if (!raw) {
    return null
  }
  const stripped = raw.replace(/[\u0000-\u001f\u007f]/g, "")
  const base = stripped.split(/[?#]/)[0]
  if (!base.startsWith("/") || base.startsWith("//")) {
    return null
  }
  const parts = base.slice(0, 300).split("/")
  const afterTransfer = parts.findIndex((seg) => seg === "transfer")
  const segments = parts.map((seg, i) => {
    // An order transfer link carries a token: everything after "transfer" goes.
    if (afterTransfer >= 0 && i > afterTransfer) return ":token"
    // An address-like segment ("jo@x.com", "%40") is replaced, whoever typed it; an order id becomes ":order"
    // so "top pages" groups every confirmation page and no order id sits in the analytics tables.
    if (/@|%40/i.test(seg)) return "[redacted]"
    if (/^order_[A-Za-z0-9]+$/.test(seg)) return ":order"
    return looksLikeToken(seg) ? ":token" : seg
  })
  return segments.join("/") || "/"
}

/** A campaign label: short, printable, no markup. */
export function cleanLabel(raw: string | undefined | null, max = 100): string | null {
  if (!raw) {
    return null
  }
  const label = raw
    .replace(/[^\p{L}\p{N} _.+:/-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, max)
  return label || null
}

/** The host of a referrer URL, nothing else (no path, query or credentials). */
export function referrerHost(raw: string | undefined | null): string | null {
  if (!raw) {
    return null
  }
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, "")
    return /^[a-z0-9.-]{3,100}$/.test(host) ? host : null
  } catch {
    return null
  }
}

// --- event parameters ------------------------------------------------------
// Every value is checked against a fixed shape. Labels are short machine words (a list name, a facet key, a tab),
// never text a shopper typed: no search terms, promo code text, addresses or names.

type ParamRule = (value: unknown) => string | number | boolean | null

const word = (max: number): ParamRule => (v) => (typeof v === "string" && /^[a-z0-9][a-z0-9_:.-]*$/i.test(v) && v.length <= max ? v.toLowerCase() : null)
const oneOf = (...values: string[]): ParamRule => (v) => (typeof v === "string" && values.includes(v) ? v : null)
const int = (min: number, max: number): ParamRule => (v) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null)
const flag: ParamRule = (v) => (typeof v === "boolean" ? v : null)
const provider: ParamRule = (v) => (typeof v === "string" && /^pp_[a-z0-9_-]{1,60}$/.test(v) ? v : null)

export const CHECKOUT_STEPS = ["address", "delivery", "age", "shipping", "payment", "review"] as const

export const EVENT_PARAMS: Partial<Record<ClientEventType, Record<string, ParamRule>>> = {
  view_item_list: { list: word(40), count: int(0, 500) },
  select_item: { list: word(40), position: int(0, 500) },
  view_cart: { count: int(0, 999) },
  add_shipping_info: { option: word(40) },
  add_payment_info: { provider },
  view_promotion: { promo: word(60), count: int(0, 100) },
  select_promotion: { promo: word(60) },
  lead: { kind: oneOf("stock_alert", "affiliate_apply", "email_signup") },
  contact: { channel: oneOf("phone", "sms", "email", "telegram", "whatsapp", "signal") },
  age_gate: { result: oneOf("passed") },
  address_set: { action: oneOf("saved", "cleared") },
  size_pick: {},
  filter_used: { facet: word(30), on: flag },
  sort_used: { sort: word(30) },
  cart_open: { count: int(0, 999) },
  quantity_change: { direction: oneOf("up", "down") },
  promo_code: { ok: flag },
  checkout_step: { step: oneOf(...CHECKOUT_STEPS) },
  payment_method: { provider },
  order_error: { kind: word(40) },
  share: { method: oneOf("native", "copy", "fallback") },
  tab_bar: { tab: word(20) },
  scroll_depth: { pct: (v) => ([25, 50, 75, 100].includes(v as number) ? (v as number) : null) },
  product_sheet_open: { position: int(0, 500) },
  remove_from_cart: { list: word(40) },
}

/** Keeps only the known keys of an event type, each checked; null when nothing valid is left. */
export function cleanParams(type: ClientEventType, raw: Record<string, unknown> | undefined): Record<string, string | number | boolean> | null {
  const rules = EVENT_PARAMS[type]
  if (!rules || !raw) return null
  const out: Record<string, string | number | boolean> = {}
  for (const [key, rule] of Object.entries(rules)) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
    const value = rule(raw[key])
    if (value !== null) out[key] = value
  }
  return Object.keys(out).length ? out : null
}

function bucket(results: number | undefined): string | null {
  if (results === undefined) {
    return null
  }
  return results === 0 ? "0" : results <= 5 ? "1-5" : "6+"
}

function catalogId(value: string | undefined): string | null {
  return value && CATALOG_ID.test(value) ? value : null
}

function cleanAttribution(raw: z.infer<typeof AttributionSchema> | undefined): Attribution | null {
  if (!raw) {
    return null
  }
  const attribution: Attribution = {
    utm_source: cleanLabel(raw.utm_source),
    utm_medium: cleanLabel(raw.utm_medium),
    utm_campaign: cleanLabel(raw.utm_campaign),
    utm_term: cleanLabel(raw.utm_term),
    utm_content: cleanLabel(raw.utm_content),
    referrer_host: referrerHost(raw.referrer),
    landing_path: cleanPath(raw.landing),
  }
  const any = Object.values(attribution).some((v) => v !== null)
  return any ? attribution : null
}

/** Validates a raw request body. Never throws. */
export function parseBatch(body: unknown): ParseResult {
  const parsed = BatchSchema.safeParse(body)
  if (!parsed.success) {
    return { ok: false, reason: "invalid_body" }
  }
  const data = parsed.data
  if (!VISITOR_KEY.test(data.vid)) {
    return { ok: false, reason: "invalid_visitor" }
  }
  const events: CleanEvent[] = []
  for (const e of data.events) {
    const path = cleanPath(e.path)
    if (!path) {
      continue
    }
    const product_id = catalogId(e.product_id)
    const variant_id = catalogId(e.variant_id)
    const order_id = catalogId(e.order_id)
    const base = {
      type: e.type,
      path,
      offset_ms: Math.min(e.t ?? 0, MAX_EVENT_AGE_MS),
      event_key: e.eid && EVENT_KEY.test(e.eid) ? e.eid : null,
      landing: e.type === "page_view" && e.landing === true,
      product_id: null as string | null,
      variant_id: null as string | null,
      order_id: null as string | null,
      quantity: null as number | null,
      detail: null as string | null,
      params: cleanParams(e.type, e.p),
    }
    switch (e.type) {
      case "product_view":
        if (!product_id) continue
        base.product_id = product_id
        break
      case "select_item":
      case "product_sheet_open":
        if (!product_id) continue
        base.product_id = product_id
        break
      case "size_pick":
        if (!product_id && !variant_id) continue
        base.product_id = product_id
        base.variant_id = variant_id
        break
      case "remove_from_cart":
      case "quantity_change":
      case "add_to_cart":
        if (!product_id && !variant_id) continue
        base.product_id = product_id
        base.variant_id = variant_id
        base.quantity = e.quantity ?? 1
        break
      case "purchase":
        if (!order_id) continue
        base.order_id = order_id
        break
      case "search":
        base.detail = bucket(e.results)
        break
      default:
        break
    }
    events.push(base)
  }
  if (events.length === 0) {
    return { ok: false, reason: "no_valid_events" }
  }
  return {
    ok: true,
    batch: {
      visitor_id: `vis_${data.vid}`,
      session_id: data.sid && SESSION_ID.test(data.sid) ? data.sid : null,
      fingerprint_id: data.fp && FINGERPRINT_ID.test(data.fp) ? data.fp : null,
      attribution: cleanAttribution(data.attr),
      events,
    },
  }
}
