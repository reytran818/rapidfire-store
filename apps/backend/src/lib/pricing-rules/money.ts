// Integer-cent money helpers for the pricing rules (payment-method pricing, first-order
// shipping, promotion caps, bundles). Medusa carries decimal major units (USD dollars);
// every rule here works in integer cents and rounds half up exactly once.

/** Converts a Medusa amount (number, numeric string, BigNumber-like) to integer cents, half up. */
export function amountToCents(amount: unknown): number {
  if (amount === null || amount === undefined || amount === "") {
    return 0
  }
  let raw: unknown = amount
  if (typeof raw === "object") {
    const o = raw as { value?: unknown; numeric?: unknown }
    raw = o.value ?? o.numeric ?? String(raw)
  }
  const n = typeof raw === "number" ? raw : Number(String(raw))
  if (!Number.isFinite(n)) {
    return 0
  }
  // Number("28.335") * 100 is 2833.4999..., so round via the decimal string instead.
  const sign = n < 0 ? -1 : 1
  const fixed = Math.abs(n).toFixed(6)
  const [whole, frac = ""] = fixed.split(".")
  const cents = Number(whole) * 100 + Number(frac.slice(0, 2).padEnd(2, "0"))
  const roundUp = Number(frac.slice(2, 3) || "0") >= 5 ? 1 : 0
  return sign * (cents + roundUp)
}

/** Integer cents to a Medusa decimal amount (dollars). */
export function centsToAmount(cents: number): number {
  return Math.round(cents) / 100
}

/** Formats cents as "$12.34". */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : ""
  const abs = Math.abs(Math.round(cents))
  return `${sign}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`
}

/** A percentage (up to 2 decimals, e.g. 5 or 2.5) as integer basis points. */
export function percentToBasisPoints(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) {
    return 0
  }
  return Math.round(percent * 100)
}

/** `percent`% of `cents`, rounded half up to a whole cent. */
export function percentOfCents(cents: number, percent: number): number {
  if (!Number.isFinite(cents) || cents <= 0) {
    return 0
  }
  const bp = percentToBasisPoints(percent)
  return Math.floor((cents * bp + 5000) / 10000)
}

/**
 * Splits `total` cents across `weights` proportionally; the parts always add up to `total`
 * (largest remainder, ties to the earlier entry).
 */
export function allocateCents(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (!weights.length) {
    return []
  }
  if (sum <= 0) {
    const base = Math.floor(total / weights.length)
    const out = weights.map(() => base)
    let rest = total - base * weights.length
    for (let i = 0; rest > 0 && i < out.length; i++, rest--) {
      out[i] += 1
    }
    return out
  }
  const exact = weights.map((w) => (total * w) / sum)
  const floors = exact.map(Math.floor)
  let rest = total - floors.reduce((a, b) => a + b, 0)
  const order = exact
    .map((e, i) => ({ i, frac: e - Math.floor(e) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
  for (const { i } of order) {
    if (rest <= 0) {
      break
    }
    floors[i] += 1
    rest -= 1
  }
  return floors
}
