// B5 (per-chain block-time skew) and B6 (the acceptance deadline is stored
// with the quote, never recomputed from config).
import { getToken } from "../lib/chains"
import { loadCryptoConfig } from "../lib/config"
import { clearPriceCache } from "../lib/pricing"
import {
  acceptanceWindow,
  BLOCK_TIME_SKEW_MS,
  blockTimeSkewMs,
  buildQuote,
  CryptoSessionData,
} from "../lib/session"
import { allocateQuoteSlot, SLOT_REUSE_COOLDOWN_MS, SlotRequest } from "../lib/slots"
import { memorySlots } from "../testing/memory-ledgers"
import type { LoadedCryptoSession } from "../workflows/steps/load-crypto-session"
import { runVerifyCryptoTx } from "../workflows/steps/verify-crypto-tx"
import { ERC20_TRANSFER_TOPIC } from "../lib/chains"

const EVM_WALLET = "0x1111111111111111111111111111111111111111"
const BTC_WALLET = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"
const HASH = "ab".repeat(32)
const MIN = 60_000
const T0 = Date.parse("2026-10-11T12:00:00Z")
const usdc = getToken("polygon", "usdc")!
const btc = getToken("bitcoin", "btc")!

const ENV_KEYS = [
  "JWT_SECRET",
  "ETHERSCAN_API_KEY",
  "CRYPTO_WALLET_POLYGON",
  "CRYPTO_WALLET_BITCOIN",
  "CRYPTO_LATE_PAYMENT_GRACE_MINUTES",
  "CRYPTO_QUOTE_TTL_MINUTES",
]
const savedEnv: Record<string, string | undefined> = {}
beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
  process.env.JWT_SECRET = "s"
  process.env.ETHERSCAN_API_KEY = "k"
  process.env.CRYPTO_WALLET_POLYGON = EVM_WALLET
  process.env.CRYPTO_WALLET_BITCOIN = BTC_WALLET
  clearPriceCache()
})
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

const hex = (n: number | bigint) => "0x" + BigInt(n).toString(16)
const pad = (addr: string) => "0x" + addr.replace("0x", "").toLowerCase().padStart(64, "0")

/** Fake mempool.space: a confirmed BTC payment of `amount` sats mined at `minedAt`. */
const mempool = (amount: string, minedAt: number) =>
  (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith("/blocks/tip/height")) {
      return new Response("110", { status: 200 })
    }
    return new Response(
      JSON.stringify({
        status: { confirmed: true, block_height: 100, block_time: Math.floor(minedAt / 1000) },
        vout: [{ scriptpubkey_address: BTC_WALLET, value: Number(amount) }],
      }),
      { status: 200 }
    )
  }) as unknown as typeof fetch

/** Fake Etherscan: a USDC transfer of `amount` mined at `minedAt`. */
const etherscan = (amount: string, minedAt: number) =>
  (async (input: RequestInfo | URL) => {
    const action = new URL(String(input)).searchParams.get("action")
    const result =
      action === "eth_getTransactionReceipt"
        ? {
            status: "0x1",
            blockNumber: hex(100),
            logs: [
              {
                address: usdc.contract,
                topics: [ERC20_TRANSFER_TOPIC, pad("0x22"), pad(EVM_WALLET)],
                data: hex(BigInt(amount)),
              },
            ],
          }
        : action === "eth_getBlockByNumber"
          ? { timestamp: hex(Math.floor(minedAt / 1000)) }
          : hex(1000)
    return new Response(JSON.stringify({ result }), { status: 200 })
  }) as unknown as typeof fetch

const btcSession = (): LoadedCryptoSession => ({
  id: "ps_btc",
  provider_id: "pp_crypto_default",
  amount: "100",
  currency_code: "usd",
  data: {
    session_id: "ps_btc",
    chain: "bitcoin",
    token: "btc",
    symbol: "BTC",
    decimals: 8,
    address: BTC_WALLET,
    contract_address: null,
    amount: "166668",
    amount_display: "0.00166668",
    dust: "1",
    dust_display: "0.00000001",
    amount_usd_cents: "10000",
    price_usd: "60000",
    required_confirmations: 2,
    quoted_at: new Date(T0).toISOString(),
    expires_at: new Date(T0 + 30 * MIN).toISOString(),
    not_after: new Date(T0 + 45 * MIN).toISOString(),
    payment_uri: "",
    explorer_tx_url: "",
    payment_notes: [],
    tx: null,
    pending_tx: null,
    verification: null,
  },
})

async function usdcSession(): Promise<LoadedCryptoSession> {
  const quote = await buildQuote({
    config: loadCryptoConfig(process.env),
    chain: "polygon",
    token: "usdc",
    totalUsd: "10",
    sessionId: "ps_usdc",
    slots: memorySlots().ledger,
    now: () => T0,
  })
  return { id: "ps_usdc", provider_id: "pp_crypto_default", amount: "10", currency_code: "usd", data: quote }
}

describe("B5: per-chain block-time skew", () => {
  it("uses about an hour for Bitcoin and two minutes for EVM chains", () => {
    expect(blockTimeSkewMs("bitcoin")).toBe(60 * MIN)
    for (const chain of ["ethereum", "polygon", "sepolia", "amoy"] as const) {
      expect(blockTimeSkewMs(chain)).toBe(2 * MIN)
    }
  })

  it("keeps every skew below the slot reuse cooldown, so uniqueness holds", () => {
    expect(Math.max(...Object.values(BLOCK_TIME_SKEW_MS))).toBeLessThan(SLOT_REUSE_COOLDOWN_MS)
  })

  it("accepts a Bitcoin block stamped up to an hour before the quote, not more", async () => {
    const verify = (minedAt: number) =>
      runVerifyCryptoTx(
        { session: btcSession(), chain: "bitcoin", tx_hash: HASH },
        { fetchFn: mempool("166668", minedAt), now: T0 + 20 * MIN }
      )
    expect(await verify(T0 - 59 * MIN)).toMatchObject({ ok: true, state: "confirmed" })
    expect(await verify(T0 - 61 * MIN)).toMatchObject({ ok: false, code: "before_quote" })
  })

  it("keeps EVM chains at two minutes", async () => {
    const s = await usdcSession()
    const verify = (minedAt: number) =>
      runVerifyCryptoTx(
        { session: s, chain: "polygon", tx_hash: "0x" + HASH },
        { fetchFn: etherscan(s.data.amount, minedAt), now: T0 + 20 * MIN }
      )
    expect(await verify(T0 - 90_000)).toMatchObject({ ok: true })
    expect(await verify(T0 - 3 * MIN)).toMatchObject({ ok: false, code: "before_quote" })
  })

  it("a reused Bitcoin amount's window starts after the previous quote's window ended", async () => {
    const { ledger } = memorySlots()
    const req = (over: Partial<SlotRequest>): SlotRequest => ({
      chain: "bitcoin",
      token: btc,
      address: BTC_WALLET,
      usdCents: BigInt(10000),
      sessionId: "ps_1",
      collectionId: "pc_1",
      ttlMs: 30 * MIN,
      graceMs: 15 * MIN,
      now: T0,
      price: async () => ({ baseUnits: BigInt(166_667), priceUsd: "60000" }),
      random: () => 0,
      ...over,
    })
    const first = await allocateQuoteSlot(req({}), ledger)
    // Too early: the amount is still held.
    const early = await allocateQuoteSlot(
      req({ sessionId: "ps_2", collectionId: "pc_2", now: first.notAfter + 30 * MIN }),
      ledger
    )
    expect(early.amount).not.toBe(first.amount)
    // After the hold, another cart may get the same amount ...
    const later = first.notAfter + SLOT_REUSE_COOLDOWN_MS + 1
    const second = await allocateQuoteSlot(
      req({ sessionId: "ps_3", collectionId: "pc_3", now: later }),
      ledger
    )
    expect(second.amount).toBe(first.amount)
    // ... but no block time can fall in both windows.
    expect(second.quotedAt - blockTimeSkewMs("bitcoin")).toBeGreaterThan(first.notAfter)
  })
})

describe("B6: the acceptance deadline is stored with the quote", () => {
  it("stores not_after (expiry + grace at quote time) in the quote and the slot", async () => {
    const { rows, ledger } = memorySlots()
    const quote = await buildQuote({
      config: loadCryptoConfig(process.env),
      chain: "polygon",
      token: "usdc",
      totalUsd: "10",
      sessionId: "ps_1",
      slots: ledger,
      now: () => T0,
    })
    expect(quote.not_after).toBe(new Date(T0 + 45 * MIN).toISOString())
    expect((rows[0].not_after as Date).getTime()).toBe(T0 + 45 * MIN)
    expect((rows[0].hold_until as Date).getTime()).toBe(T0 + 45 * MIN + SLOT_REUSE_COOLDOWN_MS)
  })

  it("a later, longer grace setting does not reopen a quote", async () => {
    const s = await usdcSession()
    process.env.CRYPTO_LATE_PAYMENT_GRACE_MINUTES = "600"
    const result = await runVerifyCryptoTx(
      { session: s, chain: "polygon", tx_hash: "0x" + HASH },
      { fetchFn: etherscan(s.data.amount, T0 + 60 * MIN), now: T0 + 61 * MIN }
    )
    expect(result).toMatchObject({ ok: false, code: "after_expiry" })
  })

  it("a later, shorter grace setting does not cut a quote short", async () => {
    const s = await usdcSession()
    process.env.CRYPTO_LATE_PAYMENT_GRACE_MINUTES = "0"
    const result = await runVerifyCryptoTx(
      { session: s, chain: "polygon", tx_hash: "0x" + HASH },
      { fetchFn: etherscan(s.data.amount, T0 + 40 * MIN), now: T0 + 41 * MIN }
    )
    expect(result).toMatchObject({ ok: true })
  })

  it("refuses a quote without a stored deadline instead of guessing one from config", async () => {
    const s = await usdcSession()
    const legacy = { ...s, data: { ...s.data, not_after: undefined } as unknown as CryptoSessionData }
    expect(acceptanceWindow(legacy.data)).toBeNull()
    expect(
      await runVerifyCryptoTx(
        { session: legacy, chain: "polygon", tx_hash: "0x" + HASH },
        { fetchFn: etherscan(s.data.amount, T0 + MIN), now: T0 + 2 * MIN }
      )
    ).toMatchObject({ ok: false, state: "invalid" })
  })

  it("a re-used native slot keeps its stored deadline when the grace config changed", async () => {
    const { ledger } = memorySlots()
    const pol = getToken("polygon", "pol")!
    const req = (over: Partial<SlotRequest>): SlotRequest => ({
      chain: "polygon",
      token: pol,
      address: EVM_WALLET,
      usdCents: BigInt(1000),
      sessionId: "ps_1",
      collectionId: "pc_1",
      ttlMs: 30 * MIN,
      graceMs: 15 * MIN,
      now: T0,
      price: async () => ({ baseUnits: BigInt("25000000000000000000"), priceUsd: "0.4" }),
      ...over,
    })
    const first = await allocateQuoteSlot(req({}), ledger)
    const again = await allocateQuoteSlot(req({ now: T0 + 10 * MIN, graceMs: 600 * MIN }), ledger)
    expect(again).toMatchObject({ reused: true, amount: first.amount, notAfter: T0 + 45 * MIN })
  })
})
