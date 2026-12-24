import { MedusaError } from "@medusajs/framework/utils"

// Loyalty arithmetic. store_credit_cents is the single source of truth:
// 1 point = $1 = 100 cents, and balances may have cents (12.34 points).
// Everything else is derived from it.

/** Dollars (a float such as 12.34) to integer cents without float drift. */
export function dollarsToCents(dollars: number): number {
  return Math.round(Number(dollars.toFixed(2)) * 100)
}

/** Exact points for a credit balance, to two decimals (1234 -> 12.34). */
export function pointsFromCents(cents: number): number {
  return Math.round(cents) / 100
}

/**
 * Whole-point mirror kept in the deprecated integer column
 * loyalty_account.points_balance. Round half away from zero, the same as
 * Postgres ROUND(), so SQL and JS agree.
 */
export function wholePointsMirror(cents: number): number {
  const rounded = Math.round(Math.abs(cents) / 100)
  return cents < 0 ? -rounded : rounded
}

/**
 * Normalises an adjustment. Credit is canonical: `delta_points` alone is
 * converted to cents; when both are given they must describe the same amount.
 */
export function resolveDeltas(input: {
  delta_points?: number
  delta_credit_cents?: number
}): { credit: number; pointsMirror: number } {
  const { delta_points: points, delta_credit_cents: credit } = input
  for (const [name, value] of [
    ["delta_points", points],
    ["delta_credit_cents", credit],
  ] as const) {
    if (value !== undefined && !Number.isFinite(value)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `${name} must be a number`)
    }
  }
  let cents: number
  if (credit !== undefined) {
    cents = Math.round(credit)
    if (points !== undefined && Math.round(points * 100) !== cents) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "delta_points and delta_credit_cents disagree (1 point = 100 cents); pass delta_credit_cents only"
      )
    }
  } else {
    cents = points !== undefined ? Math.round(points * 100) : 0
  }
  return { credit: cents, pointsMirror: wholePointsMirror(cents) }
}
