// Exact money maths for cost tracking. Staff-only; nothing here is ever sent to the store API.
//
// The unit is the MICRO-CENT: 1e-6 of a cent, 1e-8 of a dollar. Costs are stored as whole micro-cents so that a
// pound bought at $2,000 split into half-grams (a repeating decimal) loses at most half a micro-cent per receipt,
// never a float's drift. Multiplications go through BigInt (a pound-sized receipt times a per-pound price overflows a
// double); stored and returned values stay safe JS integers (< 9e15 micro-cents = $90 million).

export const MICRO_PER_CENT = 1_000_000n
export const MICRO_PER_DOLLAR = 100_000_000n

export class CostInputError extends Error {}

/** Half-up rounding of numerator / denominator. Negative numerators round half away from zero. */
export function mulDivRound(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new CostInputError("Division by zero.")
  let n = a * b
  let den = d
  if (den < 0n) {
    n = -n
    den = -den
  }
  const negative = n < 0n
  if (negative) n = -n
  const q = (2n * n + den) / (2n * den)
  return negative ? -q : q
}

export function toSafeNumber(value: bigint, what = "amount"): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CostInputError(`The ${what} is too large.`)
  }
  return Number(value)
}

/**
 * "12", "12.5", "$1,200.50" -> micro-cents. At most 4 decimals of a dollar (a price per gram such as $2.2321 is fine,
 * a fraction of a hundredth of a cent is not a real price). Zero is allowed (samples, free goods); negatives are not.
 */
export function parseDollarsToMicro(raw: string | number | null | undefined): bigint {
  if (raw === null || raw === undefined) throw new CostInputError("Enter a cost.")
  const text = String(raw).trim().replace(/^\$/, "").replace(/(?<=\d),(?=\d{3}(\D|$))/g, "")
  if (!text) throw new CostInputError("Enter a cost.")
  if (text.length > 20) throw new CostInputError("The cost is too large.")
  const match = text.match(/^(\d+)(?:\.(\d{1,4}))?$/)
  if (!match) {
    throw new CostInputError(/^-/.test(text) ? "A cost cannot be negative." : `"${String(raw).trim()}" is not a dollar amount (use digits and at most 4 decimals).`)
  }
  const dollars = BigInt(match[1])
  const fraction = BigInt((match[2] ?? "").padEnd(4, "0") || "0")
  const micro = dollars * MICRO_PER_DOLLAR + fraction * 10_000n
  if (micro > BigInt(Number.MAX_SAFE_INTEGER)) throw new CostInputError("The cost is too large.")
  return micro
}

/** Micro-cents to whole cents, half up. Used once, at the edge, for display and report totals. */
export function microToCents(micro: number | bigint): number {
  return toSafeNumber(mulDivRound(BigInt(micro), 1n, MICRO_PER_CENT), "cents")
}

/** "12.34" for 1234 cents. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : ""
  const abs = Math.abs(cents)
  return `${sign}${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`
}

/** Dollars with up to 4 decimals, trailing zeros trimmed to at least cents: for unit costs such as 2.2321. */
export function formatMicroDollars(micro: number): string {
  const sign = micro < 0 ? "-" : ""
  const abs = BigInt(Math.abs(micro))
  const tenThousandths = mulDivRound(abs, 1n, 10_000n)
  const whole = tenThousandths / 10_000n
  const frac = String(tenThousandths % 10_000n).padStart(4, "0").replace(/0+$/, "").padEnd(2, "0")
  return `${sign}${whole.toLocaleString("en-US")}.${frac}`
}
