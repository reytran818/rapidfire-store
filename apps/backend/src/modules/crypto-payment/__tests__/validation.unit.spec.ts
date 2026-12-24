import { loadCryptoConfig, getPaymentOptions, pickDefaultOption } from "../lib/config"
import { isBitcoinAddress, isEvmAddress, isValidAddress, normalizeAddress, normalizeTxHash } from "../lib/validation"

const EVM = "0x1111111111111111111111111111111111111111"
const BTC = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"
const HASH = "ab".repeat(32)

describe("addresses", () => {
  it("validates EVM addresses and rejects the zero address", () => {
    expect(isEvmAddress(EVM)).toBe(true)
    expect(isEvmAddress("0x123")).toBe(false)
    expect(isEvmAddress("0x" + "0".repeat(40))).toBe(false)
    expect(isEvmAddress(EVM.replace("0x", ""))).toBe(false)
  })

  it("validates Bitcoin addresses", () => {
    expect(isBitcoinAddress(BTC)).toBe(true)
    expect(isBitcoinAddress("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2")).toBe(true)
    expect(isBitcoinAddress(EVM)).toBe(false)
  })

  it("checks the address family of the chain", () => {
    expect(isValidAddress("polygon", EVM)).toBe(true)
    expect(isValidAddress("polygon", BTC)).toBe(false)
    expect(isValidAddress("bitcoin", BTC)).toBe(true)
    expect(isValidAddress("bitcoin", EVM)).toBe(false)
  })

  it("normalizes case for comparisons", () => {
    expect(normalizeAddress("ethereum", "0xABCDEF0123456789ABCDEF0123456789ABCDEF01")).toBe(
      "0xabcdef0123456789abcdef0123456789abcdef01"
    )
    expect(normalizeAddress("bitcoin", BTC.toUpperCase())).toBe(BTC)
  })
})

describe("normalizeTxHash", () => {
  it("canonicalizes EVM hashes with a 0x prefix", () => {
    expect(normalizeTxHash("polygon", HASH.toUpperCase())).toBe(`0x${HASH}`)
    expect(normalizeTxHash("ethereum", ` 0x${HASH} `)).toBe(`0x${HASH}`)
  })

  it("canonicalizes Bitcoin txids without a prefix", () => {
    expect(normalizeTxHash("bitcoin", `0x${HASH}`)).toBe(HASH)
  })

  it("rejects malformed hashes", () => {
    expect(normalizeTxHash("polygon", "0x1234")).toBeNull()
    expect(normalizeTxHash("polygon", "z".repeat(64))).toBeNull()
    expect(normalizeTxHash("polygon", undefined)).toBeNull()
    expect(normalizeTxHash("polygon", HASH + "00")).toBeNull()
  })

  it("treats the same hash in different notations as one value", () => {
    expect(normalizeTxHash("polygon", HASH)).toBe(normalizeTxHash("polygon", `0X${HASH.toUpperCase()}`))
  })
})

describe("loadCryptoConfig", () => {
  const base = { JWT_SECRET: "secret" }

  it("enables nothing without wallets (no hard-coded fallback)", () => {
    const config = loadCryptoConfig(base)
    expect(config.wallets).toEqual({})
    expect(getPaymentOptions(config)).toEqual([])
  })

  it("requires the explorer key for EVM chains and drops invalid wallets", () => {
    const noKey = loadCryptoConfig({ ...base, CRYPTO_WALLET_POLYGON: EVM })
    expect(noKey.wallets.polygon).toBeUndefined()
    expect(noKey.problems.join(" ")).toMatch(/ETHERSCAN_API_KEY/)

    const bad = loadCryptoConfig({ ...base, CRYPTO_WALLET_POLYGON: "nope", ETHERSCAN_API_KEY: "k" })
    expect(bad.wallets.polygon).toBeUndefined()
  })

  it("offers stablecoins without CMC and native coins only with it", () => {
    const env = { ...base, CRYPTO_WALLET_POLYGON: EVM, CRYPTO_WALLET_BITCOIN: BTC, ETHERSCAN_API_KEY: "k" }
    const withoutCmc = getPaymentOptions(loadCryptoConfig(env)).map((o) => `${o.chain}:${o.token}`)
    expect(withoutCmc).toEqual(["polygon:usdc", "polygon:usdt"])

    const withCmc = getPaymentOptions(loadCryptoConfig({ ...env, CMC_API_KEY: "c" })).map(
      (o) => `${o.chain}:${o.token}`
    )
    expect(withCmc).toEqual(["polygon:usdc", "polygon:usdt", "polygon:pol", "bitcoin:btc"])
  })

  it("ignores testnet wallets unless testnets are enabled", () => {
    const env = { ...base, CRYPTO_WALLET_SEPOLIA: EVM, ETHERSCAN_API_KEY: "k" }
    expect(loadCryptoConfig(env).wallets.sepolia).toBeUndefined()
    expect(loadCryptoConfig({ ...env, CRYPTO_ENABLE_TESTNETS: "true" }).wallets.sepolia).toBe(EVM)
  })

  it("refuses everything without a signing secret", () => {
    const config = loadCryptoConfig({ CRYPTO_WALLET_BITCOIN: BTC })
    expect(getPaymentOptions(config)).toEqual([])
  })

  it("reads confirmations, ttl, grace and completion attempts with safe defaults", () => {
    const config = loadCryptoConfig({
      ...base,
      CRYPTO_CONFIRMATIONS_BITCOIN: "6",
      CRYPTO_QUOTE_TTL_MINUTES: "-4",
      CRYPTO_LATE_PAYMENT_GRACE_MINUTES: "abc",
      CRYPTO_COMPLETION_MAX_ATTEMPTS: "0",
    })
    expect(config.confirmations.bitcoin).toBe(6)
    expect(config.confirmations.ethereum).toBe(12)
    expect(config.quoteTtlMinutes).toBe(30)
    expect(config.lateGraceMinutes).toBe(15)
    expect(config.completionMaxAttempts).toBe(5)

    const custom = loadCryptoConfig({
      ...base,
      CRYPTO_LATE_PAYMENT_GRACE_MINUTES: "0",
      CRYPTO_COMPLETION_MAX_ATTEMPTS: "3",
    })
    expect(custom.lateGraceMinutes).toBe(0)
    expect(custom.completionMaxAttempts).toBe(3)
  })

  it("no longer has an underpayment tolerance, and says so when one is set", () => {
    const config = loadCryptoConfig({ ...base, CRYPTO_UNDERPAY_TOLERANCE_PERCENT: "2" })
    expect(config).not.toHaveProperty("tolerancePercent")
    expect(config.problems.join(" ")).toMatch(/CRYPTO_UNDERPAY_TOLERANCE_PERCENT/)
    expect(loadCryptoConfig({ ...base, CRYPTO_UNDERPAY_TOLERANCE_PERCENT: "0" }).problems).toEqual([])
  })

  it("refuses CRYPTO_ENABLE_TESTNETS in production", () => {
    const env = {
      ...base,
      NODE_ENV: "production",
      CRYPTO_ENABLE_TESTNETS: "true",
      CRYPTO_WALLET_SEPOLIA: EVM,
      ETHERSCAN_API_KEY: "k",
    }
    const config = loadCryptoConfig(env)
    expect(config.enableTestnets).toBe(false)
    expect(config.wallets.sepolia).toBeUndefined()
    expect(config.problems.join(" ")).toMatch(/refused in production/)
    expect(loadCryptoConfig({ ...env, NODE_ENV: "development" }).wallets.sepolia).toBe(EVM)
  })

  it("picks stablecoins on Polygon by default", () => {
    const env = { ...base, CRYPTO_WALLET_POLYGON: EVM, CRYPTO_WALLET_ETHEREUM: EVM, ETHERSCAN_API_KEY: "k" }
    const choice = pickDefaultOption(getPaymentOptions(loadCryptoConfig(env)))
    expect(`${choice?.chain}:${choice?.token}`).toBe("polygon:usdc")
  })
})
