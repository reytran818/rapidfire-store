import { MedusaError } from "@medusajs/framework/utils"
import { ChainId, CHAINS, TokenSpec } from "./chains"

const USD_DECIMALS = 2
const PRICE_SCALE_DECIMALS = 8

const pow10 = (n: number): bigint => BigInt(10) ** BigInt(n)

/**
 * Parses a non-negative decimal string into minor units, rounding UP so a
 * customer is never quoted less than the order total.
 */
export function decimalToUnits(value: string, decimals: number): bigint {
  const trimmed = value.trim()
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `Invalid decimal amount: ${value}`)
  }
  const [whole, fraction = ""] = trimmed.split(".")
  const padded = fraction.padEnd(decimals, "0")
  const kept = padded.slice(0, decimals)
  const dropped = padded.slice(decimals)
  let units = BigInt(whole) * pow10(decimals) + (kept ? BigInt(kept) : BigInt(0))
  if (dropped && /[1-9]/.test(dropped)) {
    units += BigInt(1)
  }
  return units
}

/** Medusa passes the order total in major units (e.g. "29.99"). Returns cents. */
export function usdToCents(amount: string): bigint {
  return decimalToUnits(amount, USD_DECIMALS)
}

/** Converts a floating USD price into an integer scaled by 1e8. */
export function priceToScaled(price: number): bigint {
  if (!Number.isFinite(price) || price <= 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid USD price")
  }
  const scaled = decimalToUnits(price.toFixed(PRICE_SCALE_DECIMALS), PRICE_SCALE_DECIMALS)
  if (scaled <= BigInt(0)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "USD price is too small")
  }
  return scaled
}

/**
 * Exact amount in the token's smallest unit for a USD total (in cents).
 * Stablecoins are 1:1; native assets use the supplied USD price (scaled 1e8)
 * and round up.
 */
export function centsToTokenUnits(
  cents: bigint,
  token: TokenSpec,
  priceScaled?: bigint
): bigint {
  if (cents <= BigInt(0)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Amount must be positive")
  }
  if (token.usdPegged) {
    return cents * pow10(token.decimals - USD_DECIMALS)
  }
  if (!priceScaled || priceScaled <= BigInt(0)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `A USD price is required to quote ${token.symbol}`)
  }
  // units = cents/100 USD / (price/1e8) * 10^decimals, rounded up
  const numerator = cents * pow10(token.decimals) * pow10(PRICE_SCALE_DECIMALS)
  const denominator = priceScaled * BigInt(100)
  return (numerator + denominator - BigInt(1)) / denominator
}

/** Formats an integer amount of smallest units as a trimmed decimal string. */
export function formatUnits(value: bigint, decimals: number): string {
  const negative = value < BigInt(0)
  const abs = negative ? -value : value
  const digits = abs.toString().padStart(decimals + 1, "0")
  const whole = digits.slice(0, digits.length - decimals)
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "")
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`
}

/** Rounds a positive amount up to a whole multiple of `step`. */
export function roundUpToStep(units: bigint, step: bigint): bigint {
  if (step <= BigInt(1)) {
    return units
  }
  return ((units + step - BigInt(1)) / step) * step
}

/**
 * Wallet payment-request URI for the QR code. Bitcoin uses BIP21, EVM assets
 * use EIP-681. The plain address is always shown next to it.
 */
export function buildPaymentUri(args: {
  chain: ChainId
  token: TokenSpec
  address: string
  amountRaw: bigint
}): string {
  const { chain, token, address, amountRaw } = args
  const spec = CHAINS[chain]
  if (spec.family === "bitcoin") {
    return `bitcoin:${address}?amount=${formatUnits(amountRaw, token.decimals)}`
  }
  if (token.kind === "erc20" && token.contract) {
    return `ethereum:${token.contract}@${spec.evmChainId}/transfer?address=${address}&uint256=${amountRaw.toString()}`
  }
  return `ethereum:${address}@${spec.evmChainId}?value=${amountRaw.toString()}`
}
