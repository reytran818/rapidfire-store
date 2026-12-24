import { BigNumber, MathBN, MedusaError } from "@medusajs/framework/utils"
import type { BigNumberInput } from "@medusajs/framework/types"

// Money handling for the manual Cash App rail. Medusa stores decimal major
// units (USD dollars); comparisons are done in integer cents to avoid floats.

const STAFF_AMOUNT_RE = /^\$?\s*(\d{1,7})(?:\.(\d{1,2}))?$/

/** Parses what staff type ("54.98", "$54.98", "54.9", "54") into integer cents. */
export function parseAmountToCents(input: unknown): number | undefined {
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) {
      return undefined
    }
    return parseAmountToCents(input.toFixed(2))
  }
  if (typeof input !== "string") {
    return undefined
  }
  const match = STAFF_AMOUNT_RE.exec(input.trim().replace(/,/g, ""))
  if (!match) {
    return undefined
  }
  const dollars = Number.parseInt(match[1], 10)
  const cents = Number.parseInt((match[2] ?? "0").padEnd(2, "0"), 10)
  return dollars * 100 + cents
}

/** Converts a Medusa amount (number, string, BigNumber or raw value) to integer cents, rounded half up. */
export function medusaAmountToCents(amount: BigNumberInput | { value: string } | null | undefined): number {
  if (amount === null || amount === undefined) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Amount is missing")
  }
  const value =
    typeof amount === "object" && !(amount instanceof BigNumber) && "value" in amount
      ? amount.value
      : (amount as BigNumberInput)
  const fixed = MathBN.convert(value).toFixed(2)
  const cents = parseAmountToCents(fixed)
  if (cents === undefined) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Amount is not a valid non-negative USD amount")
  }
  return cents
}

export function centsToDecimal(cents: number): string {
  const whole = Math.floor(cents / 100)
  const rest = String(cents % 100).padStart(2, "0")
  return `${whole}.${rest}`
}

export function formatUsdCents(cents: number): string {
  const whole = Math.floor(cents / 100).toLocaleString("en-US")
  return `$${whole}.${String(cents % 100).padStart(2, "0")}`
}

export type AmountCheck =
  | { ok: true; expected_cents: number; received_cents: number }
  | { ok: false; reason: "invalid" | "mismatch"; expected_cents: number; received_cents?: number }

/**
 * The amount staff saw arrive in Cash App must equal the order's payment
 * amount to the cent. Over- and underpayments need a human decision (order
 * edit or refund), so they are refused here.
 */
export function checkReceivedAmount(expectedCents: number, received: unknown): AmountCheck {
  const receivedCents = parseAmountToCents(received)
  if (receivedCents === undefined) {
    return { ok: false, reason: "invalid", expected_cents: expectedCents }
  }
  if (receivedCents !== expectedCents) {
    return {
      ok: false,
      reason: "mismatch",
      expected_cents: expectedCents,
      received_cents: receivedCents,
    }
  }
  return { ok: true, expected_cents: expectedCents, received_cents: receivedCents }
}
