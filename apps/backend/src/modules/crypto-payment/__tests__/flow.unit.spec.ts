import type { Logger } from "@medusajs/framework/types"
import { MedusaError, PaymentSessionStatus } from "@medusajs/framework/utils"
import { CRYPTO_UNAVAILABLE_MESSAGE } from "../../../lib/crypto-payments"
import { formatUnits } from "../lib/amounts"
import { ERC20_TRANSFER_TOPIC, getToken } from "../lib/chains"
import { loadCryptoConfig } from "../lib/config"
import { clearPriceCache } from "../lib/pricing"
import { signVerification } from "../lib/signature"
import { buildQuote, CryptoSessionData, hasValidVerification } from "../lib/session"
import { QuoteSlotLedger, QuoteSlotRow } from "../lib/slots"
import CryptoPaymentProviderService from "../service"
import { runReserveCryptoTx, ReservationDeps } from "../workflows/steps/reserve-crypto-tx"
import { runVerifyCryptoTx, VerifyCryptoTxResult } from "../workflows/steps/verify-crypto-tx"
import type { LoadedCryptoSession } from "../workflows/steps/load-crypto-session"

const WALLET = "0x1111111111111111111111111111111111111111"
const OTHER = "0x2222222222222222222222222222222222222222"
const HASH = "0x" + "ab".repeat(32)
const SECRET = "unit-test-secret"
const MIN = 60_000

const ENV_KEYS = [
  "CRYPTO_PAYMENTS_ENABLED",
  "NODE_ENV",
  "JWT_SECRET",
  "COOKIE_SECRET",
  "CRYPTO_SIGNING_SECRET",
  "ETHERSCAN_API_KEY",
  "CMC_API_KEY",
  "CRYPTO_WALLET_POLYGON",
  "CRYPTO_WALLET_BITCOIN",
  "CRYPTO_WALLET_ETHEREUM",
  "CRYPTO_QUOTE_TTL_MINUTES",
  "CRYPTO_LATE_PAYMENT_GRACE_MINUTES",
]
const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
  process.env.CRYPTO_PAYMENTS_ENABLED = "true"
  clearPriceCache()
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

function configure() {
  process.env.JWT_SECRET = SECRET
  process.env.ETHERSCAN_API_KEY = "k"
  process.env.CRYPTO_WALLET_POLYGON = WALLET
}

/** In-memory amount ledger with the unique (chain, token, address, amount) index. */
function memorySlots() {
  const rows: QuoteSlotRow[] = []
  let seq = 0
  const ledger: QuoteSlotLedger = {
    listCryptoQuoteSlots: async (filter) =>
      rows.filter((r) => Object.entries(filter).every(([k, v]) => (r as Record<string, unknown>)[k] === v)),
    createCryptoQuoteSlots: async (data) => {
      if (rows.some((r) => r.chain === data.chain && r.token === data.token && r.address === data.address && r.amount === data.amount)) {
        throw new Error("duplicate key value violates unique constraint")
      }
      const row = { id: `cqs_${++seq}`, ...data } as QuoteSlotRow
      rows.push(row)
      return row
    },
    updateCryptoQuoteSlots: async (data) => {
      Object.assign(rows.find((r) => r.id === data.id)!, data)
    },
    deleteCryptoQuoteSlots: async (ids) => {
      for (const id of Array.isArray(ids) ? ids : [ids]) {
        rows.splice(rows.findIndex((r) => r.id === id), 1)
      }
    },
  }
  return { rows, ledger }
}

const pad = (addr: string) => "0x" + addr.replace("0x", "").toLowerCase().padStart(64, "0")
const hex = (n: number | bigint) => "0x" + BigInt(n).toString(16)

describe("CryptoPaymentProviderService", () => {
  const make = (slots = memorySlots().ledger, collection: string | null = null) =>
    new CryptoPaymentProviderService(
      { cryptoQuoteDeps: { slots, collectionOf: async () => collection } },
      {}
    )

  it("refuses new sessions while off even with a configured wallet", async () => {
    configure()
    delete process.env.CRYPTO_PAYMENTS_ENABLED
    await expect(make().initiatePayment({ amount: 10, currency_code: "usd", data: { session_id: "off" } })).rejects.toThrow("Crypto payments are not available")
  })

  it("refuses a new quote through updatePayment while off", async () => {
    configure()
    delete process.env.CRYPTO_PAYMENTS_ENABLED
    await expect(make().updatePayment({ amount: 10, currency_code: "usd", data: { session_id: "off", requote: true } })).rejects.toThrow("Crypto payments are not available")
  })

  it("keeps an existing quote usable for transaction updates after crypto is switched off", async () => {
    configure()
    const provider = make()
    const input = { amount: 10, currency_code: "usd", data: { session_id: "existing" } }
    const created = await provider.initiatePayment(input)
    delete process.env.CRYPTO_PAYMENTS_ENABLED
    const updated = await provider.updatePayment({ ...input, data: { ...created.data, pending_tx: HASH } })
    expect(updated.data).toMatchObject({ amount: created.data?.amount, pending_tx: HASH })
  })

  it("has identifier crypto", () => {
    expect(CryptoPaymentProviderService.identifier).toBe("crypto")
  })

  it("keeps the missing wallet diagnostic in the log and offers another payment method at checkout", async () => {
    process.env.JWT_SECRET = SECRET
    const warn = jest.fn()
    const provider = new CryptoPaymentProviderService({ logger: { warn } as unknown as Logger }, {})
    await expect(
      provider.initiatePayment({ amount: 10, currency_code: "usd", data: { session_id: "payses_1" } })
    ).rejects.toMatchObject({ code: "shopper_refusal", message: CRYPTO_UNAVAILABLE_MESSAGE })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("no chain is fully configured"))
  })

  it("refuses non-USD currencies", async () => {
    configure()
    await expect(
      make().initiatePayment({ amount: 10, currency_code: "eur", data: { session_id: "payses_1" } })
    ).rejects.toThrow(MedusaError)
  })

  it("refuses an unavailable chain/token", async () => {
    configure()
    await expect(
      make().initiatePayment({
        amount: 10,
        currency_code: "usd",
        data: { session_id: "payses_1", chain: "bitcoin", token: "btc" },
      })
    ).rejects.toMatchObject({
      code: "shopper_refusal",
      message: "That crypto payment option is not available. Please choose another.",
    })
  })

  it("initiates a USDC quote with a unique exact amount (total + dust), address and expiry", async () => {
    configure()
    const { rows, ledger } = memorySlots()
    const out = await make(ledger).initiatePayment({
      amount: 29.99,
      currency_code: "usd",
      data: { session_id: "payses_1" },
    })
    const data = out.data as unknown as CryptoSessionData
    expect(out.status).toBe(PaymentSessionStatus.PENDING)
    expect(data).toMatchObject({
      session_id: "payses_1",
      chain: "polygon",
      token: "usdc",
      address: WALLET,
      amount_usd_cents: "2999",
      required_confirmations: 64,
      tx: null,
      pending_tx: null,
      verification: null,
    })
    // The acceptance deadline is stored with the quote (expiry + 15 min grace).
    expect(Date.parse(data.not_after)).toBe(Date.parse(data.expires_at) + 15 * MIN)
    // Job bookkeeping is not kept in customer-readable session data.
    for (const key of ["first_submitted_at", "completion_attempts", "completion_failed"]) {
      expect(data).not.toHaveProperty(key)
    }
    const dust = BigInt(data.amount) - BigInt(29_990_000)
    expect(dust).toBeGreaterThanOrEqual(BigInt(1))
    expect(dust).toBeLessThanOrEqual(BigInt(9999))
    expect(data.dust).toBe(dust.toString())
    // amount_display is what the storefront shows: it must carry the dust.
    expect(data.amount_display).toBe(formatUnits(BigInt(data.amount), 6))
    expect(data.dust_display).toBe(formatUnits(dust, 6))
    expect(data.payment_uri).toContain(`uint256=${data.amount}`)
    expect(data.payment_notes.join(" ")).toMatch(/exactly/)
    expect(Date.parse(data.expires_at)).toBeGreaterThan(Date.now())
    expect(rows).toHaveLength(1)
  })

  it("gives concurrent sessions for the same total different exact amounts", async () => {
    configure()
    const { ledger } = memorySlots()
    const provider = make(ledger)
    const amounts = new Set<string>()
    for (let i = 0; i < 20; i++) {
      const { data } = await provider.initiatePayment({
        amount: 9.99,
        currency_code: "usd",
        data: { session_id: `payses_${i}` },
      })
      amounts.add((data as unknown as CryptoSessionData).amount)
    }
    expect(amounts.size).toBe(20)
  })

  it("overwrites server-owned fields a client tried to preset", async () => {
    configure()
    const { data } = await make().initiatePayment({
      amount: 10,
      currency_code: "usd",
      data: {
        session_id: "payses_1",
        not_after: "2099-01-01T00:00:00Z",
        pending_tx: { hash: HASH, chain: "polygon", submitted_at: "2099-01-01T00:00:00Z" },
        tx: { hash: HASH, chain: "polygon", status: "confirmed" },
        verification: { signature: "a".repeat(64), verified_at: "2099-01-01T00:00:00Z" },
      },
    })
    expect(data).toMatchObject({ pending_tx: null, tx: null, verification: null })
    expect((data as unknown as CryptoSessionData).not_after).not.toBe("2099-01-01T00:00:00Z")
  })

  it("stays pending until a signed verification is attached", async () => {
    configure()
    const provider = make()
    const { data } = await provider.initiatePayment({
      amount: 10,
      currency_code: "usd",
      data: { session_id: "payses_1" },
    })
    const pending = await provider.authorizePayment({ data, context: { idempotency_key: "payses_1" } })
    expect(pending.status).toBe(PaymentSessionStatus.PENDING)

    const quote = data as unknown as CryptoSessionData
    const verified: CryptoSessionData = {
      ...quote,
      tx: { hash: HASH, chain: "polygon", status: "confirmed", confirmations: 70, required: 64, received: quote.amount },
      verification: {
        signature: signVerification(SECRET, {
          session_id: "payses_1",
          chain: "polygon",
          token: "usdc",
          address: WALLET,
          amount: quote.amount,
          tx_hash: HASH,
        }),
        verified_at: new Date().toISOString(),
      },
    }
    const authorized = await provider.authorizePayment({
      data: verified as unknown as Record<string, unknown>,
      context: { idempotency_key: "payses_1" },
    })
    expect(authorized.status).toBe(PaymentSessionStatus.AUTHORIZED)

    // The same record presented for a different session must not authorize.
    const other = await provider.authorizePayment({
      data: verified as unknown as Record<string, unknown>,
      context: { idempotency_key: "payses_2" },
    })
    expect(other.status).toBe(PaymentSessionStatus.PENDING)
  })

  it("does not trust client-supplied verification data", async () => {
    configure()
    const provider = make()
    const { data } = await provider.initiatePayment({
      amount: 10,
      currency_code: "usd",
      data: { session_id: "payses_1" },
    })
    const forged = {
      ...data,
      tx: { hash: HASH, chain: "polygon", status: "confirmed", confirmations: 99, required: 64, received: "1" },
      verification: { signature: "a".repeat(64), verified_at: new Date().toISOString() },
    }
    const result = await provider.authorizePayment({ data: forged, context: { idempotency_key: "payses_1" } })
    expect(result.status).toBe(PaymentSessionStatus.PENDING)
    expect(hasValidVerification(forged as Partial<CryptoSessionData>, SECRET)).toBe(false)
  })

  it("keeps an attached transaction on update when the total is unchanged, re-quotes otherwise", async () => {
    configure()
    const provider = make()
    const { data } = await provider.initiatePayment({
      amount: 10,
      currency_code: "usd",
      data: { session_id: "payses_1" },
    })
    const withTx = { ...data, tx: { hash: HASH, status: "pending" } }
    const same = await provider.updatePayment({ amount: 10, currency_code: "usd", data: withTx })
    expect((same.data as Record<string, unknown>).tx).toEqual({ hash: HASH, status: "pending" })

    // Job bookkeeping on a paid session survives even if the wallet config changed.
    delete process.env.CRYPTO_WALLET_POLYGON
    const changedConfig = new CryptoPaymentProviderService(
      { cryptoQuoteDeps: { slots: memorySlots().ledger, collectionOf: async () => null } },
      {}
    )
    const kept = await changedConfig.updatePayment({
      amount: 10,
      currency_code: "usd",
      data: { ...withTx, completion_attempts: 2 },
    })
    expect(kept.data).toMatchObject({ amount: (data as Record<string, unknown>).amount, completion_attempts: 2 })
    configure()

    const changed = await provider.updatePayment({ amount: 12, currency_code: "usd", data: withTx })
    const requoted = changed.data as unknown as CryptoSessionData
    expect(BigInt(requoted.amount) - BigInt(12_000_000)).toBeGreaterThan(BigInt(0))
    expect(requoted.tx).toBeNull()

    const forcedAddress = await provider.updatePayment({
      amount: 10,
      currency_code: "usd",
      data: { ...data, address: OTHER },
    })
    expect((forcedAddress.data as unknown as CryptoSessionData).address).toBe(WALLET)
  })

  it("keeps the same exact amount when the quote is refreshed for the same total", async () => {
    configure()
    const provider = make()
    const { data } = await provider.initiatePayment({
      amount: 10,
      currency_code: "usd",
      data: { session_id: "payses_1" },
    })
    const refreshed = await provider.updatePayment({
      amount: 10,
      currency_code: "usd",
      data: { session_id: "payses_1", chain: "polygon", token: "usdc", requote: true },
    })
    expect((refreshed.data as unknown as CryptoSessionData).amount).toBe(
      (data as unknown as CryptoSessionData).amount
    )
    expect((refreshed.data as unknown as CryptoSessionData).quoted_at).toBe(
      (data as unknown as CryptoSessionData).quoted_at
    )
  })

  it("lets a replacement session of the same cart keep the amount, but never another cart", async () => {
    configure()
    const { ledger } = memorySlots()
    const first = await make(ledger, "pay_col_cart1").initiatePayment({
      amount: 10,
      currency_code: "usd",
      data: { session_id: "payses_1" },
    })
    const replacement = await make(ledger, "pay_col_cart1").initiatePayment({
      amount: 10,
      currency_code: "usd",
      data: { session_id: "payses_2" },
    })
    const otherCart = await make(ledger, "pay_col_cart2").initiatePayment({
      amount: 10,
      currency_code: "usd",
      data: { session_id: "payses_3" },
    })
    const amount = (d: unknown) => (d as CryptoSessionData).amount
    expect(amount(replacement.data)).toBe(amount(first.data))
    expect(amount(otherCart.data)).not.toBe(amount(first.data))
  })
})

describe("buildQuote", () => {
  it("prices native assets from CoinMarketCap, rounds up and adds dust (mocked HTTP)", async () => {
    process.env.JWT_SECRET = SECRET
    process.env.ETHERSCAN_API_KEY = "k"
    process.env.CRYPTO_WALLET_POLYGON = WALLET
    process.env.CMC_API_KEY = "cmc"
    const config = loadCryptoConfig(process.env)
    const fetchFn = jest.fn(async () =>
      new Response(
        JSON.stringify({ status: { error_code: 0 }, data: { POL: { quote: { USD: { price: 0.4 } } } } }),
        { status: 200 }
      )
    ) as unknown as typeof fetch

    const quote = await buildQuote({
      config,
      chain: "polygon",
      token: "pol",
      totalUsd: "10",
      sessionId: "payses_1",
      slots: memorySlots().ledger,
      fetchFn,
      random: () => 4216,
    })
    // $10 / $0.40 = 25 POL, plus 4,217 micro-POL of dust.
    expect(quote.amount).toBe("25004217000000000000")
    expect(quote.amount_display).toBe("25.004217")
    expect(quote.dust_display).toBe("0.004217")
    expect(quote.price_usd).toBe("0.4")
    expect(quote.payment_notes.join(" ")).toMatch(/regular wallet/)
    expect((fetchFn as unknown as jest.Mock).mock.calls[0][0]).toContain("symbol=POL")
  })

  it("fails (never guesses a rate) when the price source is down", async () => {
    process.env.JWT_SECRET = SECRET
    process.env.ETHERSCAN_API_KEY = "k"
    process.env.CRYPTO_WALLET_POLYGON = WALLET
    process.env.CMC_API_KEY = "cmc"
    const config = loadCryptoConfig(process.env)
    const fetchFn = jest.fn(async () => new Response("no", { status: 500 })) as unknown as typeof fetch
    await expect(
      buildQuote({
        config,
        chain: "polygon",
        token: "pol",
        totalUsd: "10",
        sessionId: "payses_1",
        slots: memorySlots().ledger,
        fetchFn,
      })
    ).rejects.toThrow(/Unable to price/)
  })
})

describe("runVerifyCryptoTx", () => {
  // Quote made at T0; TTL 30 min; grace 15 min.
  const T0 = Date.parse("2026-10-11T12:00:00Z")
  const usdc = getToken("polygon", "usdc")!

  async function session(
    totalUsd = "10",
    overrides: Partial<CryptoSessionData> = {},
    id = "payses_1",
    slots = memorySlots().ledger
  ): Promise<LoadedCryptoSession> {
    configure()
    const config = loadCryptoConfig(process.env)
    const quote = await buildQuote({
      config,
      chain: "polygon",
      token: "usdc",
      totalUsd,
      sessionId: id,
      slots,
      now: () => T0,
    })
    return {
      id,
      provider_id: "pp_crypto_default",
      amount: totalUsd,
      currency_code: "usd",
      data: { ...quote, ...overrides },
    }
  }

  /** Fake Etherscan: a USDC transfer of `amount` to the wallet, mined at `minedAt` in block `block`. */
  const explorer = (
    opts: { amount?: bigint | string; minedAt?: number; block?: number; latest?: number; receipt?: unknown } = {}
  ) =>
    jest.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      const action = url.searchParams.get("action")
      const block = opts.block ?? 100
      const receipt =
        opts.receipt !== undefined
          ? opts.receipt
          : {
              status: "0x1",
              blockNumber: hex(block),
              logs: [
                {
                  address: usdc.contract,
                  topics: [ERC20_TRANSFER_TOPIC, pad(OTHER), pad(WALLET)],
                  data: hex(BigInt(opts.amount ?? 0)),
                },
              ],
            }
      const result =
        action === "eth_getTransactionReceipt"
          ? receipt
          : action === "eth_getBlockByNumber"
            ? { timestamp: hex(Math.floor((opts.minedAt ?? T0 + 5 * MIN) / 1000)) }
            : action === "eth_blockNumber"
              ? hex(opts.latest ?? block + 1000)
              : null
      return new Response(JSON.stringify({ result }), { status: 200 })
    }) as unknown as typeof fetch

  it("confirms an exact payment and normalizes the hash", async () => {
    const s = await session()
    const result = await runVerifyCryptoTx(
      { session: s, chain: "polygon", tx_hash: HASH.toUpperCase().replace("0X", "") },
      { fetchFn: explorer({ amount: s.data.amount }), now: T0 + 6 * MIN }
    )
    expect(result).toMatchObject({ ok: true, state: "confirmed", tx: { hash: HASH, received: s.data.amount } })
  })

  it("reviewer's case: one 250 USDC transfer at block 1,000,000 confirms neither a $9.99 nor a $200 quote", async () => {
    const slots = memorySlots().ledger
    const cheap = await session("9.99", {}, "payses_cheap", slots)
    const big = await session("200", {}, "payses_big", slots)
    const fetchFn = explorer({ amount: BigInt(250_000_000), block: 1_000_000, latest: 1_000_100 })
    for (const s of [cheap, big]) {
      expect(
        await runVerifyCryptoTx({ session: s, chain: "polygon", tx_hash: HASH }, { fetchFn, now: T0 + 6 * MIN })
      ).toMatchObject({ ok: false, state: "rejected", code: "amount_mismatch" })
    }
  })

  it("a transfer of exactly one quote's amount pays that quote only", async () => {
    const slots = memorySlots().ledger
    const a = await session("10", {}, "payses_a", slots)
    const b = await session("10", {}, "payses_b", slots)
    expect(a.data.amount).not.toBe(b.data.amount)
    const fetchFn = explorer({ amount: a.data.amount })
    expect(
      await runVerifyCryptoTx({ session: a, chain: "polygon", tx_hash: HASH }, { fetchFn, now: T0 + 6 * MIN })
    ).toMatchObject({ ok: true })
    expect(
      await runVerifyCryptoTx({ session: b, chain: "polygon", tx_hash: HASH }, { fetchFn, now: T0 + 6 * MIN })
    ).toMatchObject({ ok: false, code: "amount_mismatch" })
  })

  it("rejects an old transfer (replay) mined before the quote, allowing two minutes of skew", async () => {
    const s = await session()
    const at = (minedAt: number) =>
      runVerifyCryptoTx(
        { session: s, chain: "polygon", tx_hash: HASH },
        { fetchFn: explorer({ amount: s.data.amount, minedAt }), now: T0 + 6 * MIN }
      )
    expect(await at(T0 - 3 * MIN)).toMatchObject({ ok: false, state: "rejected", code: "before_quote" })
    expect(await at(T0 - 90_000)).toMatchObject({ ok: true })
  })

  it("accepts a transfer mined after expiry but within the grace period, judged by block time", async () => {
    const s = await session()
    // Checked an hour later (e.g. by the background job): block time decides.
    const result = await runVerifyCryptoTx(
      { session: s, chain: "polygon", tx_hash: HASH },
      { fetchFn: explorer({ amount: s.data.amount, minedAt: T0 + 44 * MIN }), now: T0 + 90 * MIN }
    )
    expect(result).toMatchObject({ ok: true, state: "confirmed" })
  })

  it("rejects a transfer mined after expiry plus grace", async () => {
    const s = await session()
    const result = await runVerifyCryptoTx(
      { session: s, chain: "polygon", tx_hash: HASH },
      { fetchFn: explorer({ amount: s.data.amount, minedAt: T0 + 46 * MIN }), now: T0 + 46 * MIN }
    )
    expect(result).toMatchObject({ ok: false, state: "rejected", code: "after_expiry" })
  })

  it("honours the grace period configured when the quote was made", async () => {
    process.env.CRYPTO_LATE_PAYMENT_GRACE_MINUTES = "0"
    const s = await session()
    expect(
      await runVerifyCryptoTx(
        { session: s, chain: "polygon", tx_hash: HASH },
        { fetchFn: explorer({ amount: s.data.amount, minedAt: T0 + 31 * MIN }), now: T0 + 31 * MIN }
      )
    ).toMatchObject({ ok: false, code: "after_expiry" })
  })

  it("keeps waiting for an unmined hash during the grace period, and expires it after", async () => {
    const s = await session()
    const notMined = explorer({ receipt: null })
    expect(
      await runVerifyCryptoTx({ session: s, chain: "polygon", tx_hash: HASH }, { fetchFn: notMined, now: T0 + 35 * MIN })
    ).toMatchObject({ ok: false, state: "awaiting", hash: HASH })
    expect(
      await runVerifyCryptoTx({ session: s, chain: "polygon", tx_hash: HASH }, { fetchFn: notMined, now: T0 + 46 * MIN })
    ).toMatchObject({ ok: false, state: "expired" })
  })

  it("rejects a hash for the wrong chain or a malformed hash", async () => {
    const s = await session()
    expect(await runVerifyCryptoTx({ session: s, chain: "ethereum", tx_hash: HASH })).toMatchObject({
      ok: false,
      state: "invalid",
    })
    expect(await runVerifyCryptoTx({ session: s, chain: "polygon", tx_hash: "0x12" })).toMatchObject({
      ok: false,
      state: "invalid",
    })
  })

  it("maps explorer outcomes to rejected / unavailable", async () => {
    const s = await session()
    expect(
      await runVerifyCryptoTx(
        { session: s, chain: "polygon", tx_hash: HASH },
        { fetchFn: explorer({ receipt: { status: "0x0", blockNumber: hex(1), logs: [] } }), now: T0 + MIN }
      )
    ).toMatchObject({ ok: false, state: "rejected", code: "tx_failed" })
    const down = jest.fn(async () => new Response("x", { status: 502 })) as unknown as typeof fetch
    expect(
      await runVerifyCryptoTx({ session: s, chain: "polygon", tx_hash: HASH }, { fetchFn: down, now: T0 + MIN })
    ).toMatchObject({ ok: false, state: "unavailable" })
  })

  it("will not accept a second, different hash once one is confirmed", async () => {
    const s = await session("10", {
      tx: { hash: HASH, chain: "polygon", status: "confirmed", confirmations: 70, required: 64, received: "10000000" },
    })
    expect(await runVerifyCryptoTx({ session: s, chain: "polygon", tx_hash: "0x" + "cd".repeat(32) })).toMatchObject({
      ok: false,
      state: "already_verified",
    })
  })
})

describe("runReserveCryptoTx (the ledger, in memory)", () => {
  type Row = {
    id: string
    chain: string
    tx_hash: string
    payment_session_id: string
    token: string
    address: string
    expected_amount: string
    received_amount: string | null
    status: "pending" | "confirmed"
  }

  function makeDeps(liveSessions: string[]) {
    const rows: Row[] = []
    let seq = 0
    const deps: ReservationDeps = {
      ledger: {
        listCryptoUsedTxes: async (filter) =>
          rows.filter((r) => Object.entries(filter).every(([k, v]) => (r as Record<string, unknown>)[k] === v)),
        createCryptoUsedTxes: async (data) => {
          // Mirrors the unique (chain, tx_hash) index.
          if (rows.some((r) => r.chain === data.chain && r.tx_hash === data.tx_hash)) {
            throw new Error("duplicate key value violates unique constraint")
          }
          const row = { id: `ctx_${++seq}`, ...data } as Row
          rows.push(row)
          return row
        },
        updateCryptoUsedTxes: async (data) => {
          const row = rows.find((r) => r.id === data.id)
          Object.assign(row!, data)
          return row
        },
        deleteCryptoUsedTxes: async (ids) => {
          for (const id of Array.isArray(ids) ? ids : [ids]) {
            rows.splice(rows.findIndex((r) => r.id === id), 1)
          }
        },
      },
      sessionExists: async (id) => liveSessions.includes(id),
    }
    return { rows, deps }
  }

  const loaded = (sessionId: string, amount = "10004217"): LoadedCryptoSession => ({
    id: sessionId,
    provider_id: "pp_crypto_default",
    amount: "10",
    currency_code: "usd",
    data: { chain: "polygon", token: "usdc", address: WALLET, amount } as CryptoSessionData,
  })
  const verified = (
    hash = HASH,
    status: "pending" | "confirmed" = "confirmed",
    received = "10004217"
  ): VerifyCryptoTxResult => ({
    ok: true as const,
    state: status,
    tx: { hash, chain: "polygon" as const, status, confirmations: 70, required: 64, received },
  })
  const awaiting = (hash = HASH): VerifyCryptoTxResult => ({
    ok: false,
    state: "awaiting",
    message: "not found yet",
    hash,
  })
  const input = (sessionId: string, verification: VerifyCryptoTxResult, amount?: string) => ({
    session: loaded(sessionId, amount),
    verification,
  })

  it("reserves a new hash, and the same session can re-check it", async () => {
    const { rows, deps } = makeDeps(["s1", "s2"])
    expect((await runReserveCryptoTx(input("s1", verified(HASH, "pending")), deps)).result).toEqual({ reserved: true })
    expect((await runReserveCryptoTx(input("s1", verified()), deps)).result).toEqual({ reserved: true })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: "confirmed", received_amount: "10004217" })
  })

  it("reserves a submitted hash that is not mined yet, bound to the session", async () => {
    const { rows, deps } = makeDeps(["s1", "s2"])
    expect((await runReserveCryptoTx(input("s1", awaiting()), deps)).result).toEqual({ reserved: true })
    expect(rows).toEqual([
      expect.objectContaining({ tx_hash: HASH, payment_session_id: "s1", status: "pending", received_amount: null }),
    ])
  })

  it("does not hand a reserved pending hash to another session; both stay contested until mined", async () => {
    const { rows, deps } = makeDeps(["s1", "s2"])
    await runReserveCryptoTx(input("s1", awaiting()), deps)
    // Not mined yet, from another session: nobody can tell who paid yet.
    expect((await runReserveCryptoTx(input("s2", awaiting(), "20000001"), deps)).result).toEqual({
      reserved: false,
      reason: "contested",
    })
    expect(rows[0].payment_session_id).toBe("s1")
  })

  it("keeps a pending hash for its holder once mined with the holder's amount", async () => {
    const { rows, deps } = makeDeps(["s1", "s2"])
    await runReserveCryptoTx(input("s1", awaiting()), deps)
    // s2 was (wrongly) quoted the same amount: still refused, the holder keeps it.
    expect((await runReserveCryptoTx(input("s2", verified()), deps)).result.reserved).toBe(false)
    expect(rows[0].payment_session_id).toBe("s1")
  })

  it("lets the real payer displace a session that grabbed its unmined hash first", async () => {
    const { rows, deps } = makeDeps(["attacker", "payer"])
    await runReserveCryptoTx(input("attacker", awaiting(), "999"), deps)
    const out = await runReserveCryptoTx(input("payer", verified()), deps)
    expect(out.result).toEqual({ reserved: true })
    expect(rows[0]).toMatchObject({ payment_session_id: "payer", received_amount: "10004217" })
    expect(out.compensation.taken_over).toMatchObject({ payment_session_id: "attacker", received_amount: null })
  })

  it("refuses a hash already used by another live session", async () => {
    const { rows, deps } = makeDeps(["s1", "s2"])
    await runReserveCryptoTx(input("s1", verified()), deps)
    expect((await runReserveCryptoTx(input("s2", verified()), deps)).result).toEqual({
      reserved: false,
      reason: "duplicate",
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].payment_session_id).toBe("s1")
  })

  it("takes over from a deleted session only when the exact amounts match, with rollback info", async () => {
    const { rows, deps } = makeDeps(["s2", "s3"])
    rows.push({
      id: "ctx_old",
      chain: "polygon",
      tx_hash: HASH,
      payment_session_id: "s1",
      token: "usdc",
      address: WALLET,
      expected_amount: "10004217",
      received_amount: null,
      status: "pending",
    })
    // Different exact amount: refused even though s1 is gone.
    expect((await runReserveCryptoTx(input("s3", awaiting(), "10000555"), deps)).result.reserved).toBe(false)
    // Same exact amount (the replacement session of the same cart): taken over.
    const out = await runReserveCryptoTx(input("s2", verified()), deps)
    expect(out.result).toEqual({ reserved: true })
    expect(rows[0].payment_session_id).toBe("s2")
    expect(out.compensation.taken_over).toMatchObject({ id: "ctx_old", payment_session_id: "s1" })
  })

  it("drops a session's earlier unconfirmed hash when it submits another", async () => {
    const { rows, deps } = makeDeps(["s1"])
    await runReserveCryptoTx(input("s1", awaiting("0x" + "11".repeat(32))), deps)
    const out = await runReserveCryptoTx(input("s1", verified("0x" + "22".repeat(32), "pending")), deps)
    expect(rows.map((r) => r.tx_hash)).toEqual(["0x" + "22".repeat(32)])
    expect(out.compensation.dropped?.map((r) => r.tx_hash)).toEqual(["0x" + "11".repeat(32)])
  })

  it("survives losing a create race by re-reading the winner", async () => {
    const { rows, deps } = makeDeps(["s1", "s2"])
    const realList = deps.ledger.listCryptoUsedTxes
    let first = true
    deps.ledger.listCryptoUsedTxes = async (filter) => {
      if (first && filter.tx_hash === HASH) {
        first = false
        return [] // s2 sees nothing yet ...
      }
      return realList(filter)
    }
    await runReserveCryptoTx(input("s1", verified()), deps) // ... but s1 wins the insert
    first = true
    const out = await runReserveCryptoTx(input("s2", verified()), deps)
    expect(out.result).toEqual({ reserved: false, reason: "duplicate" })
    expect(rows).toHaveLength(1)
  })

  it("does nothing for a transaction that was rejected", async () => {
    const { rows, deps } = makeDeps(["s1"])
    const out = await runReserveCryptoTx(
      input("s1", { ok: false, state: "rejected", message: "x", code: "amount_mismatch" }),
      deps
    )
    expect(out.result).toEqual({ reserved: false, reason: "not_verified" })
    expect(rows).toHaveLength(0)
  })
})
