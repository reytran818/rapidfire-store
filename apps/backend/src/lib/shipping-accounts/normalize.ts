import { createHmac } from "node:crypto"
import { normaliseBuyerEmail } from "../pricing-rules/first-order"

// Match keys for "is this the same customer?". Only digests are stored: the shipping account tables never hold a raw
// email, phone number or street address. Digests are KEYED (HMAC-SHA-256 with SHIPPING_ACCOUNTS_MATCH_KEY), so the rows
// alone cannot be tested against guessed emails, phones or addresses. Each row stores the key id beside its digests;
// rows written under another key (or the old unkeyed digests, key id null) are left out of matching until the backfill
// script recomputes them from the order (`--rehash`). No key = matching refuses to run; there is no unkeyed fallback.

export const MATCH_KEY_ENV = "SHIPPING_ACCOUNTS_MATCH_KEY"
/** Bump when the key derivation or the normalisation changes: every stored digest then needs a rehash. */
export const MATCH_KEY_VERSION = "v2"
export const MIN_MATCH_KEY_LENGTH = 32

export const MATCH_KEY_MISSING = `Customer matching is off: ${MATCH_KEY_ENV} is not set (at least ${MIN_MATCH_KEY_LENGTH} characters). Ask the owner to set it, then restart the backend.`

export class MatchKeyMissingError extends Error {
  constructor(message: string = MATCH_KEY_MISSING) {
    super(message)
    this.name = "MatchKeyMissingError"
  }
}

export type MatchKeyConfig = { ok: true; id: string; secret: Buffer } | { ok: false; message: string }

/** Reads the matching key from the environment. The secret never leaves this object; the id is a short fingerprint. */
export function matchKeyFrom(env: Record<string, string | undefined> = process.env): MatchKeyConfig {
  const raw = (env[MATCH_KEY_ENV] ?? "").trim()
  if (raw.length < MIN_MATCH_KEY_LENGTH) return { ok: false, message: MATCH_KEY_MISSING }
  const secret = Buffer.from(raw, "utf8")
  const fingerprint = createHmac("sha256", secret).update(`rf-ship-key-id:${MATCH_KEY_VERSION}`).digest("hex").slice(0, 12)
  return { ok: true, id: `${MATCH_KEY_VERSION}.${fingerprint}`, secret }
}

export function requireMatchKey(env: Record<string, string | undefined> = process.env): Extract<MatchKeyConfig, { ok: true }> {
  const key = matchKeyFrom(env)
  if (!key.ok) throw new MatchKeyMissingError(key.message)
  return key
}

export type AddressLike = { address_1?: string | null; address_2?: string | null; postal_code?: string | null; phone?: string | null } | null | undefined

export type OrderKeyInput = {
  customer_id?: string | null
  email?: string | null
  phone?: string | null
  shipping_address?: AddressLike
}

export type MatchKeys = {
  customer_id: string | null
  email_digest: string | null
  phone_digest: string | null
  address_digest: string | null
}

export type KeyedMatchKeys = MatchKeys & { key_id: string }

export const KEY_KINDS = ["customer", "email", "phone", "address"] as const
export type KeyKind = (typeof KEY_KINDS)[number]

export function digestOf(kind: Exclude<KeyKind, "customer">, value: string, key: MatchKeyConfig): string {
  if (!key || !key.ok) throw new MatchKeyMissingError(key && !key.ok ? key.message : undefined)
  return createHmac("sha256", key.secret).update(`rf-ship-${kind}:${value}`).digest("hex").slice(0, 32)
}

/** Digits only; a US number keeps its last ten digits. Fewer than seven digits is not a phone number. */
export function normalisePhone(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  let digits = raw.replace(/\D/g, "")
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1)
  return digits.length >= 7 ? digits : null
}

const STREET_WORDS: Record<string, string> = {
  street: "st", avenue: "ave", av: "ave", boulevard: "blvd", road: "rd", drive: "dr", lane: "ln", court: "ct",
  place: "pl", terrace: "ter", highway: "hwy", parkway: "pkwy", circle: "cir", square: "sq", trail: "trl",
  north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw",
}
/** Words that introduce a unit. "#" is split out as its own token first. */
const UNIT_MARKERS = new Set(["#", "apartment", "apt", "unit", "suite", "ste", "number", "no", "room", "rm", "flat", "bldg", "building", "fl", "floor"])

function tokens(value: string | null | undefined): string[] {
  return (value ?? "")
    .toLowerCase()
    .replace(/#/g, " # ")
    .replace(/[.,'"/\\-]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w in STREET_WORDS ? STREET_WORDS[w] : w))
}

/** Splits a line at its first unit marker: the street part and the unit tokens (markers dropped). */
function splitUnit(line: string[]): { street: string[]; unit: string[] } {
  const at = line.findIndex((w) => UNIT_MARKERS.has(w))
  if (at < 0) return { street: line, unit: [] }
  return { street: line.slice(0, at), unit: line.slice(at).filter((w) => !UNIT_MARKERS.has(w)) }
}

/**
 * Street + unit + 5-digit ZIP, folded so "12 Example Street Apt 4" and "12 example st #4" agree, and the unit is the same
 * whether it was typed on line 1 or line 2 ("12 Example St Unit 4" = "12 Example St" + "Unit 4" = "12 Example St" + "4").
 * Null without a street or ZIP.
 */
export function addressKey(address: AddressLike): string | null {
  if (!address) return null
  const one = splitUnit(tokens(address.address_1))
  const twoTokens = tokens(address.address_2)
  const two = splitUnit(twoTokens)
  // Line 2 without a marker is the unit itself ("4", "4B"); with one, its words before the marker stay unit words too.
  const lineTwoUnit = two.unit.length || twoTokens.some((w) => UNIT_MARKERS.has(w)) ? [...two.street, ...two.unit] : twoTokens
  const street = one.street.join(" ")
  const zip = (address.postal_code ?? "").replace(/\D/g, "").slice(0, 5)
  if (!street || zip.length !== 5) return null
  const unit = [...one.unit, ...lineTwoUnit].join(" ")
  return `${street}|${unit}|${zip}`
}

export function keysForOrder(order: OrderKeyInput, key: MatchKeyConfig): KeyedMatchKeys {
  if (!key || !key.ok) throw new MatchKeyMissingError(key && !key.ok ? key.message : undefined)
  const email = normaliseBuyerEmail(order.email ?? null)
  const phone = normalisePhone(order.phone ?? null) ?? normalisePhone(order.shipping_address?.phone ?? null)
  const address = addressKey(order.shipping_address)
  return {
    customer_id: order.customer_id || null,
    email_digest: email ? digestOf("email", email, key) : null,
    phone_digest: phone ? digestOf("phone", phone, key) : null,
    address_digest: address ? digestOf("address", address, key) : null,
    key_id: key.id,
  }
}

/** "kind:value" keys used to group orders into one person. */
export function personKeysOf(keys: Partial<MatchKeys>): string[] {
  const out: string[] = []
  if (keys.customer_id) out.push(`customer:${keys.customer_id}`)
  if (keys.email_digest) out.push(`email:${keys.email_digest}`)
  if (keys.phone_digest) out.push(`phone:${keys.phone_digest}`)
  if (keys.address_digest) out.push(`address:${keys.address_digest}`)
  return out
}
