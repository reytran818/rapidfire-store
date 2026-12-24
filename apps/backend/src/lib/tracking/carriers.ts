// Carrier tracking links (parity O20). Pure functions: given a carrier and a tracking number, build the carrier's
// public tracking page; given only a number, guess the carrier from its format. Validation is deliberately light:
// it catches a typo or the wrong carrier, it does not try to be every carrier's check-digit algorithm, and an
// unknown carrier ("other") only needs a plausible token.
//
// The same numbers feed the shipped email, the account order page and the order confirmation page (the label's
// tracking_url is filled in on shipment.created, src/subscribers/shipment-tracking-link.ts).

export const CARRIERS = ["usps", "ups", "fedex", "dhl", "ontrac", "other"] as const
export type Carrier = (typeof CARRIERS)[number]

export const CARRIER_LABELS: Record<Carrier, string> = {
  usps: "USPS",
  ups: "UPS",
  fedex: "FedEx",
  dhl: "DHL",
  ontrac: "OnTrac",
  other: "Other carrier",
}

/** Spaces, dashes and case do not matter on a label; the carrier sites want it plain. */
export function normalizeTrackingNumber(raw: string): string {
  return raw.replace(/[\s-]+/g, "").toUpperCase()
}

type Rule = { test: RegExp; hint: string }

// Formats, lightly: UPS "1Z" + 16; USPS 20 to 22 digits (92/93/94/95 + ...) or two letters + 9 digits + US;
// FedEx 12, 15, 20 or 22 digits; DHL 10 digits (Express) or JD/JJD + 18 digits (eCommerce); OnTrac C/D + 14 digits.
const RULES: Record<Exclude<Carrier, "other">, Rule> = {
  usps: { test: /^(9\d{19,21}|\d{20,22}|[A-Z]{2}\d{9}US)$/, hint: "20 to 22 digits (often starting 92, 93 or 94), or 2 letters, 9 digits and US" },
  ups: { test: /^1Z[0-9A-Z]{16}$/, hint: "starts with 1Z and has 18 characters" },
  fedex: { test: /^(\d{12}|\d{15}|\d{20}|\d{22})$/, hint: "12, 15, 20 or 22 digits" },
  dhl: { test: /^(\d{10,11}|JJ?D\d{18,19}|GM\d{16,18})$/, hint: "10 digits (Express) or starts with JD or GM (eCommerce)" },
  ontrac: { test: /^[CD]\d{14}$/, hint: "starts with C or D followed by 14 digits" },
}

const GENERIC = /^[A-Z0-9]{6,40}$/

/** Best guess of the carrier from the number alone, or null. UPS and USPS are checked first (most distinctive). */
export function detectCarrier(raw: string): Carrier | null {
  const n = normalizeTrackingNumber(raw)
  if (RULES.ups.test.test(n)) return "ups"
  if (RULES.ontrac.test.test(n)) return "ontrac"
  if (/^[A-Z]{2}\d{9}US$/.test(n) || /^9[2-5]\d{18,20}$/.test(n)) return "usps"
  if (/^(JJ?D\d{18,19}|GM\d{16,18})$/.test(n)) return "dhl"
  if (/^\d{12}$|^\d{15}$/.test(n)) return "fedex"
  if (/^\d{10}$/.test(n)) return "dhl"
  if (RULES.usps.test.test(n)) return "usps"
  if (RULES.fedex.test.test(n)) return "fedex"
  return null
}

export type TrackingCheck = { ok: true; number: string } | { ok: false; message: string }

/** Light validation of what staff typed against the chosen carrier. */
export function validateTrackingNumber(carrier: Carrier, raw: string): TrackingCheck {
  const number = normalizeTrackingNumber(raw ?? "")
  if (!number) {
    return { ok: false, message: "Enter the tracking number" }
  }
  if (carrier === "other") {
    return GENERIC.test(number)
      ? { ok: true, number }
      : { ok: false, message: "A tracking number is letters and digits only (6 to 40 characters)" }
  }
  const rule = RULES[carrier]
  if (!GENERIC.test(number) || !rule.test.test(number)) {
    return {
      ok: false,
      message: `That does not look like a ${CARRIER_LABELS[carrier]} tracking number (${rule.hint}). Check it, or choose Other carrier.`,
    }
  }
  return { ok: true, number }
}

const BUILDERS: Record<Carrier, (n: string) => string> = {
  usps: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(n)}`,
  ups: (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}`,
  fedex: (n) => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}`,
  dhl: (n) => `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${encodeURIComponent(n)}`,
  ontrac: (n) => `https://www.ontrac.com/tracking?number=${encodeURIComponent(n)}`,
  // A neutral multi-carrier page for carriers we do not know; swap this one constant to change it.
  other: (n) => `https://t.17track.net/en#nums=${encodeURIComponent(n)}`,
}

/** The carrier's public tracking page for this number. Always https; the number is URL-encoded. */
export function buildTrackingUrl(carrier: Carrier, raw: string): string {
  return BUILDERS[carrier](normalizeTrackingNumber(raw))
}

const HOSTS: Array<[RegExp, Carrier]> = [
  [/(^|\.)usps\.com$/, "usps"],
  [/(^|\.)ups\.com$/, "ups"],
  [/(^|\.)fedex\.com$/, "fedex"],
  [/(^|\.)dhl\.com$/, "dhl"],
  [/(^|\.)ontrac\.com$/, "ontrac"],
]

/** An https URL, or null (javascript:, data:, http: and garbage are all refused). */
export function safeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw.trim())
    return url.protocol === "https:" && url.hostname ? url.toString() : null
  } catch {
    return null
  }
}

export function carrierFromUrl(url: string | null): Carrier | null {
  if (!url) return null
  try {
    const host = new URL(url).hostname.toLowerCase()
    return HOSTS.find(([re]) => re.test(host))?.[1] ?? null
  } catch {
    return null
  }
}

export type ResolvedTracking = {
  number: string | null
  url: string | null
  carrier: Carrier | null
  carrierLabel: string | null
}

/**
 * What the customer sees for one shipment label. A staff-entered https link wins; otherwise the carrier (staff's
 * choice, else guessed from the number) builds one; an unknown number gets the generic page. No number and no
 * link: nothing.
 */
export function resolveTracking(input: {
  trackingNumber?: string | null
  trackingUrl?: string | null
  carrier?: Carrier | null
}): ResolvedTracking {
  const number = input.trackingNumber ? normalizeTrackingNumber(input.trackingNumber) : null
  const given = safeHttpsUrl(input.trackingUrl)
  if (given) {
    const carrier = input.carrier ?? carrierFromUrl(given)
    return { number, url: given, carrier, carrierLabel: carrier ? CARRIER_LABELS[carrier] : null }
  }
  if (!number) {
    return { number: null, url: null, carrier: null, carrierLabel: null }
  }
  const carrier = input.carrier ?? detectCarrier(number) ?? "other"
  return {
    number,
    url: buildTrackingUrl(carrier, number),
    carrier: carrier === "other" ? null : carrier,
    carrierLabel: carrier === "other" ? null : CARRIER_LABELS[carrier],
  }
}
