import { ChainId, CHAIN_IDS, CHAINS, TokenId, TokenSpec } from "./chains"
import { isValidAddress } from "./validation"

export type CryptoConfig = {
  /** Validated receiving addresses by chain. Chains without one are disabled. */
  wallets: Partial<Record<ChainId, string>>
  explorerApiKey?: string
  explorerApiBase: string
  bitcoinApiBase: string
  cmcApiKey?: string
  confirmations: Record<ChainId, number>
  quoteTtlMinutes: number
  /**
   * A transaction mined (by block time) up to this many minutes after the
   * quote expired is still accepted.
   */
  lateGraceMinutes: number
  /** Cart-completion attempts the background job makes for a paid session. */
  completionMaxAttempts: number
  enableTestnets: boolean
  /** HMAC key that signs verified-transaction records inside session data. */
  signingSecret?: string
  /** Human-readable reasons chains were skipped (for logs; never contains secrets). */
  problems: string[]
}

export type PaymentOption = {
  chain: ChainId
  chain_label: string
  token: TokenId
  symbol: string
  decimals: number
  testnet: boolean
}

type Env = Record<string, string | undefined>

const clean = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

const positiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? "", 10)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback
}

const intInRange = (
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): number => {
  const parsed = Number.parseInt(value ?? "", 10)
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback
}

export function loadCryptoConfig(env: Env = process.env): CryptoConfig {
  const problems: string[] = []
  let enableTestnets = clean(env.CRYPTO_ENABLE_TESTNETS) === "true"
  if (enableTestnets && clean(env.NODE_ENV) === "production") {
    // Testnet coins are free: never let them pay for real orders.
    enableTestnets = false
    problems.push('CRYPTO_ENABLE_TESTNETS="true" is refused in production; testnets stay disabled')
  }
  const explorerApiKey = clean(env.ETHERSCAN_API_KEY)

  const wallets: Partial<Record<ChainId, string>> = {}
  const confirmations = {} as Record<ChainId, number>

  for (const id of CHAIN_IDS) {
    const chain = CHAINS[id]
    const suffix = id.toUpperCase()
    confirmations[id] = positiveInt(
      env[`CRYPTO_CONFIRMATIONS_${suffix}`],
      chain.defaultConfirmations
    )

    const wallet = clean(env[`CRYPTO_WALLET_${suffix}`])
    if (!wallet) {
      continue
    }
    if (chain.testnet && !enableTestnets) {
      problems.push(`${id}: testnet wallet ignored (CRYPTO_ENABLE_TESTNETS is not "true")`)
      continue
    }
    if (!isValidAddress(id, wallet)) {
      problems.push(`${id}: CRYPTO_WALLET_${suffix} is not a valid address`)
      continue
    }
    if (chain.family === "evm" && !explorerApiKey) {
      problems.push(`${id}: ETHERSCAN_API_KEY is required to verify EVM transactions`)
      continue
    }
    wallets[id] = wallet
  }

  const tolerance = clean(env.CRYPTO_UNDERPAY_TOLERANCE_PERCENT)
  if (tolerance && Number.parseFloat(tolerance) !== 0) {
    // Exact-amount matching is what binds a transfer to one quote; a tolerance
    // would let one transfer match several quotes, so it no longer exists.
    problems.push(
      "CRYPTO_UNDERPAY_TOLERANCE_PERCENT is no longer supported and is ignored (amounts must match exactly)"
    )
  }

  return {
    wallets,
    explorerApiKey,
    explorerApiBase:
      clean(env.ETHERSCAN_API_BASE_URL) ?? "https://api.etherscan.io/v2/api",
    bitcoinApiBase: (
      clean(env.BITCOIN_API_BASE_URL) ?? "https://mempool.space/api"
    ).replace(/\/+$/, ""),
    cmcApiKey: clean(env.CMC_API_KEY),
    confirmations,
    quoteTtlMinutes: intInRange(env.CRYPTO_QUOTE_TTL_MINUTES, 30, 1, 1440),
    lateGraceMinutes: intInRange(env.CRYPTO_LATE_PAYMENT_GRACE_MINUTES, 15, 0, 1440),
    completionMaxAttempts: intInRange(env.CRYPTO_COMPLETION_MAX_ATTEMPTS, 5, 1, 50),
    enableTestnets,
    signingSecret:
      clean(env.CRYPTO_SIGNING_SECRET) ?? clean(env.JWT_SECRET) ?? clean(env.COOKIE_SECRET),
    problems,
  }
}

function tokenAvailable(config: CryptoConfig, token: TokenSpec): boolean {
  // Native assets need an FX quote; stablecoins are priced 1:1 with USD.
  return token.usdPegged || Boolean(config.cmcApiKey)
}

/** The chain/token pairs this deployment can currently take payment in. */
export function getPaymentOptions(config: CryptoConfig): PaymentOption[] {
  if (!config.signingSecret) {
    return []
  }
  const options: PaymentOption[] = []
  for (const id of CHAIN_IDS) {
    if (!config.wallets[id]) {
      continue
    }
    const chain = CHAINS[id]
    for (const token of chain.tokens) {
      if (!tokenAvailable(config, token)) {
        continue
      }
      options.push({
        chain: id,
        chain_label: chain.label,
        token: token.id,
        symbol: token.symbol,
        decimals: token.decimals,
        testnet: chain.testnet,
      })
    }
  }
  return options
}

// First available option wins when the storefront does not choose one:
// stablecoins on cheap chains first, then the rest.
const DEFAULT_PREFERENCE: Array<[ChainId, TokenId]> = [
  ["polygon", "usdc"],
  ["polygon", "usdt"],
  ["ethereum", "usdc"],
  ["ethereum", "usdt"],
  ["bitcoin", "btc"],
  ["ethereum", "eth"],
  ["polygon", "pol"],
]

export function pickDefaultOption(options: PaymentOption[]): PaymentOption | undefined {
  for (const [chain, token] of DEFAULT_PREFERENCE) {
    const match = options.find((o) => o.chain === chain && o.token === token)
    if (match) {
      return match
    }
  }
  return options[0]
}
