import { ChainId, CHAINS } from "./chains"

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
// Same pattern the original app used for BTC addresses (bech32 or base58).
const BTC_ADDRESS = /^(bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/
const HEX_64 = /^[0-9a-fA-F]{64}$/
const ZERO_ADDRESS = /^0x0{40}$/i

export function isEvmAddress(value: string): boolean {
  return EVM_ADDRESS.test(value) && !ZERO_ADDRESS.test(value)
}

export function isBitcoinAddress(value: string): boolean {
  return BTC_ADDRESS.test(value)
}

/** Validates a receiving address for the chain's address family. */
export function isValidAddress(chain: ChainId, value: string): boolean {
  const trimmed = value.trim()
  return CHAINS[chain].family === "bitcoin"
    ? isBitcoinAddress(trimmed)
    : isEvmAddress(trimmed)
}

/** Canonical comparison form: EVM and bech32 are case-insensitive. */
export function normalizeAddress(chain: ChainId, value: string): string {
  const trimmed = value.trim()
  if (CHAINS[chain].family === "evm") {
    return trimmed.toLowerCase()
  }
  return trimmed.toLowerCase().startsWith("bc1") ? trimmed.toLowerCase() : trimmed
}

/**
 * Returns the canonical transaction hash (EVM: 0x + 64 lower-case hex;
 * Bitcoin: 64 lower-case hex) or null when the input is not a valid hash.
 */
export function normalizeTxHash(chain: ChainId, value: unknown): string | null {
  if (typeof value !== "string") {
    return null
  }
  const stripped = value.trim().replace(/^0x/i, "")
  if (!HEX_64.test(stripped)) {
    return null
  }
  const lower = stripped.toLowerCase()
  return CHAINS[chain].family === "evm" ? `0x${lower}` : lower
}
