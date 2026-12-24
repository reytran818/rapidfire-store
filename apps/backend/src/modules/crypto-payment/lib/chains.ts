// Static chain and token catalogue. Contract addresses are the official
// Circle (USDC) and Tether (USDT) deployments, the same ones the original
// Rapidfire app used (lib/usdc.ts, lib/usdt.ts). Wallets are NOT here: they come
// from env (see config.ts) and are never hard-coded.

export type ChainId = "bitcoin" | "ethereum" | "polygon" | "sepolia" | "amoy"
export type TokenId = "btc" | "eth" | "pol" | "usdc" | "usdt"

export type TokenSpec = {
  id: TokenId
  symbol: string
  decimals: number
  kind: "native" | "erc20"
  /** ERC-20 contract (lower case). Absent for native assets. */
  contract?: string
  /** Pegged 1:1 to USD (no FX quote needed). */
  usdPegged: boolean
  /** CoinMarketCap symbols to try, in order, for native assets. */
  cmcSymbols?: string[]
  /**
   * Per-quote "dust": every quote adds between 1 and `max` steps of `step`
   * base units so that each open quote has a unique exact amount. Native
   * amounts are also rounded up to a whole step so they stay readable.
   */
  dust: { step: bigint; max: number }
}

export type ChainFamily = "bitcoin" | "evm"

export type ChainSpec = {
  id: ChainId
  label: string
  family: ChainFamily
  /** EVM chain id (Etherscan v2 `chainid`). */
  evmChainId?: number
  testnet: boolean
  defaultConfirmations: number
  explorerTxUrl: string
  tokens: TokenSpec[]
}

// Dust ranges, chosen to stay around a cent or less (BTC: under about $1):
// - USDC/USDT (6 decimals): 0.000001 to 0.009999
// - ETH: 1 to 9,999 gwei (at most 0.00001 ETH)
// - POL: 0.000001 to 0.009999 POL
// - BTC: 1 to 999 sats (at most 0.00001 BTC)
const STABLE_DUST = { step: BigInt(1), max: 9999 }
const ETH_DUST = { step: BigInt(10) ** BigInt(9), max: 9999 }
const POL_DUST = { step: BigInt(10) ** BigInt(12), max: 9999 }
const BTC_DUST = { step: BigInt(1), max: 999 }

const usdc = (contract: string): TokenSpec => ({
  id: "usdc",
  symbol: "USDC",
  decimals: 6,
  kind: "erc20",
  contract: contract.toLowerCase(),
  usdPegged: true,
  dust: STABLE_DUST,
})

const usdt = (contract: string): TokenSpec => ({
  id: "usdt",
  symbol: "USDT",
  decimals: 6,
  kind: "erc20",
  contract: contract.toLowerCase(),
  usdPegged: true,
  dust: STABLE_DUST,
})

export const CHAINS: Record<ChainId, ChainSpec> = {
  polygon: {
    id: "polygon",
    label: "Polygon",
    family: "evm",
    evmChainId: 137,
    testnet: false,
    defaultConfirmations: 64,
    explorerTxUrl: "https://polygonscan.com/tx/",
    tokens: [
      usdc("0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"),
      usdt("0xc2132D05D31c914a87C6611C10748AEb04B58e8F"),
      {
        id: "pol",
        symbol: "POL",
        decimals: 18,
        kind: "native",
        usdPegged: false,
        cmcSymbols: ["POL", "MATIC"],
        dust: POL_DUST,
      },
    ],
  },
  ethereum: {
    id: "ethereum",
    label: "Ethereum",
    family: "evm",
    evmChainId: 1,
    testnet: false,
    defaultConfirmations: 12,
    explorerTxUrl: "https://etherscan.io/tx/",
    tokens: [
      usdc("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"),
      usdt("0xdAC17F958D2ee523a2206206994597C13D831ec7"),
      {
        id: "eth",
        symbol: "ETH",
        decimals: 18,
        kind: "native",
        usdPegged: false,
        cmcSymbols: ["ETH"],
        dust: ETH_DUST,
      },
    ],
  },
  bitcoin: {
    id: "bitcoin",
    label: "Bitcoin",
    family: "bitcoin",
    testnet: false,
    defaultConfirmations: 2,
    explorerTxUrl: "https://mempool.space/tx/",
    tokens: [
      {
        id: "btc",
        symbol: "BTC",
        decimals: 8,
        kind: "native",
        usdPegged: false,
        cmcSymbols: ["BTC"],
        dust: BTC_DUST,
      },
    ],
  },
  sepolia: {
    id: "sepolia",
    label: "Ethereum Sepolia (testnet)",
    family: "evm",
    evmChainId: 11155111,
    testnet: true,
    defaultConfirmations: 3,
    explorerTxUrl: "https://sepolia.etherscan.io/tx/",
    tokens: [
      usdc("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"),
      usdt("0x274ddDb1aa6047E5C3559F633cE261971FEf3257"),
      {
        id: "eth",
        symbol: "ETH",
        decimals: 18,
        kind: "native",
        usdPegged: false,
        cmcSymbols: ["ETH"],
        dust: ETH_DUST,
      },
    ],
  },
  amoy: {
    id: "amoy",
    label: "Polygon Amoy (testnet)",
    family: "evm",
    evmChainId: 80002,
    testnet: true,
    defaultConfirmations: 3,
    explorerTxUrl: "https://amoy.polygonscan.com/tx/",
    tokens: [
      usdc("0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582"),
      {
        id: "pol",
        symbol: "POL",
        decimals: 18,
        kind: "native",
        usdPegged: false,
        cmcSymbols: ["POL", "MATIC"],
        dust: POL_DUST,
      },
    ],
  },
}

export const CHAIN_IDS = Object.keys(CHAINS) as ChainId[]

export function isChainId(value: unknown): value is ChainId {
  return typeof value === "string" && value in CHAINS
}

export function getToken(chain: ChainId, token: unknown): TokenSpec | undefined {
  return CHAINS[chain].tokens.find((t) => t.id === token)
}

/** ERC-20 Transfer(address,address,uint256) topic. */
export const ERC20_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
