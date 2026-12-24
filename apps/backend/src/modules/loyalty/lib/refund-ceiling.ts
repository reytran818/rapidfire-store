import { toCents } from "../../affiliate/lib/money"

// Pure, dependency-free: imported by the server refund workflow and by the admin Refund form, so both use ONE rule.

type Row = { amount?: unknown; raw_amount?: unknown }
// Medusa stores money with 20 decimal places (BigNumber precision 20), so the form must see residues that small.
const SCALE = 20
const UNIT = 10n ** BigInt(SCALE)

// Plain decimal text of a number or numeric string, expanding exponent notation exactly (no float round trip).
function plain(text: string): string | null {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text)
  if (!match || (!match[2] && !match[3])) return null
  const [, sign, whole = "", fraction = "", exponent] = match
  if (!exponent) return `${sign}${whole || "0"}.${fraction}`
  // Position of the decimal point within all digits, counted from the start of whole + fraction.
  const at = whole.length + Number(exponent)
  const all = whole + fraction
  if (at <= 0) return `${sign}0.${"0".repeat(-at)}${all}`
  if (at >= all.length) return `${sign}${all}${"0".repeat(at - all.length)}.`
  return `${sign}${all.slice(0, at)}.${all.slice(at)}`
}

// Exact decimal value of a money field, scaled to 20 decimal places as a BigInt.
function scaled(value: unknown): bigint {
  const raw = typeof value === "object" && value !== null && "value" in (value as Record<string, unknown>)
    ? (value as { value: unknown }).value
    : value
  if (raw === null || raw === undefined || raw === "") return 0n
  if (typeof raw === "number" && !Number.isFinite(raw)) return 0n
  const text = plain(String(raw).trim())
  if (!text) return 0n
  const match = /^([+-]?)(\d*)\.(\d*)$/.exec(text)
  if (!match) return 0n
  const [, sign, whole, fraction] = match
  const digits = BigInt((whole || "0") + fraction.slice(0, SCALE).padEnd(SCALE, "0"))
  return sign === "-" ? -digits : digits
}

function decimal(value: bigint): string {
  const negative = value < 0n
  const abs = negative ? -value : value
  const fraction = (abs % UNIT).toString().padStart(SCALE, "0")
  return `${negative ? "-" : ""}${abs / UNIT}.${fraction}`
}

/** Exact unrounded remaining balance: sum of captures minus sum of refunds, as a decimal string. */
export function exactRemaining(captures: Row[] | undefined, refunds: Row[] | undefined): string {
  const sum = (rows: Row[] | undefined) => (rows ?? []).reduce((total, row) => total + scaled(row.raw_amount ?? row.amount), 0n)
  return decimal(sum(captures) - sum(refunds))
}

/**
 * The most that may be refunded, in whole cents: the exact remaining balance rounded ONCE, or 0.01 when a positive
 * balance is under half a cent; 0 when nothing is left.
 */
export function refundCeilingCents(remaining: number | string): number {
  const n = Number(remaining)
  if (!Number.isFinite(n) || !(n > 0)) return 0
  return Math.max(1, toCents(n))
}

/** Ceiling for a payment from its capture and refund rows. */
export function paymentRefundCeilingCents(payment: { captures?: Row[]; refunds?: Row[] }): number {
  return refundCeilingCents(exactRemaining(payment.captures, payment.refunds))
}
