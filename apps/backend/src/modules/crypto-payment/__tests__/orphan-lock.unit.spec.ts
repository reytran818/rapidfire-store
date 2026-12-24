// B3 (deleted paid sessions are logged and recorded; carts are locked while a
// payment is being confirmed) and B4 (only an allow-list reaches customers).
import { MedusaError } from "@medusajs/framework/utils"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  CART_LOCKED_MESSAGE,
  cartIsLocked,
  cryptoCartLock,
  cryptoCartLockRoutes,
  cryptoPaymentCollectionLock,
  sessionLocksCart,
} from "../lib/cart-lock"
import { publicSessionData } from "../lib/public-view"
import { ORPHANED_PREFIX, STAFF_ACTION_PREFIX } from "../lib/recheck"
import { CryptoSessionData } from "../lib/session"
import { signVerification } from "../lib/signature"
import CryptoPaymentProviderService from "../service"
import { memorySlots, memoryStates } from "../testing/memory-ledgers"

const WALLET = "0x1111111111111111111111111111111111111111"
const HASH = "0x" + "ab".repeat(32)
const SECRET = "unit-test-secret"
const NOW = Date.parse("2026-10-11T12:00:00Z")
const MIN = 60_000

const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = ["JWT_SECRET", "ETHERSCAN_API_KEY", "CRYPTO_WALLET_POLYGON"]
beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
  }
  process.env.JWT_SECRET = SECRET
  process.env.ETHERSCAN_API_KEY = "k"
  process.env.CRYPTO_WALLET_POLYGON = WALLET
})
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

const quote = (over: Partial<CryptoSessionData> = {}): CryptoSessionData => ({
  session_id: "payses_1",
  chain: "polygon",
  token: "usdc",
  symbol: "USDC",
  decimals: 6,
  address: WALLET,
  contract_address: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
  amount: "10004217",
  amount_display: "10.004217",
  dust: "4217",
  dust_display: "0.004217",
  amount_usd_cents: "1000",
  price_usd: null,
  required_confirmations: 64,
  quoted_at: new Date(NOW).toISOString(),
  expires_at: new Date(NOW + 30 * MIN).toISOString(),
  not_after: new Date(NOW + 45 * MIN).toISOString(),
  payment_uri: "ethereum:...",
  explorer_tx_url: "https://polygonscan.com/tx/",
  payment_notes: ["Send exactly the amount shown"],
  tx: null,
  pending_tx: null,
  verification: null,
  ...over,
})

const verifiedQuote = () => {
  const q = quote({
    tx: { hash: HASH, chain: "polygon", status: "confirmed", confirmations: 70, required: 64, received: "10004217" },
  })
  q.verification = {
    signature: signVerification(SECRET, {
      session_id: "payses_1",
      chain: "polygon",
      token: "usdc",
      address: WALLET,
      amount: q.amount,
      tx_hash: HASH,
    }),
    verified_at: new Date(NOW).toISOString(),
  }
  return q
}

describe("B3: deletePayment never drops a paid session silently", () => {
  function provider() {
    const states = memoryStates()
    const logs: string[] = []
    const service = new CryptoPaymentProviderService(
      {
        logger: { error: (m: string) => logs.push(m), warn: () => undefined, info: () => undefined } as never,
        cryptoQuoteDeps: { slots: memorySlots().ledger, collectionOf: async () => "pay_col_1" },
        cryptoOrphanDeps: {
          ledger: states.ledger,
          collectionOf: async () => "pay_col_1",
          cartOf: async () => "cart_1",
        },
      } as never,
      {}
    )
    return { service, states, logs }
  }

  it("logs PAID CRYPTO ORDER NEEDS STAFF ACTION with every id, and records the orphan", async () => {
    const { service, states, logs } = provider()
    await service.deletePayment({ data: verifiedQuote() as unknown as Record<string, unknown> })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(new RegExp(`^${STAFF_ACTION_PREFIX}`))
    for (const part of ["payses_1", "cart_1", "pay_col_1", "polygon", HASH, "10004217"]) {
      expect(logs[0]).toContain(part)
    }
    expect(states.byId("payses_1")).toMatchObject({
      status: "verified",
      cart_id: "cart_1",
      payment_collection_id: "pay_col_1",
      tx_hash: HASH,
      orphan: expect.objectContaining({ verified: true, tx_hash: HASH, amount: "10004217" }),
    })
    expect(states.byId("payses_1")?.orphaned_at).toBeTruthy()
  })

  it("logs SUBMITTED CRYPTO PAYMENT ORPHANED for a hash not seen on-chain, keeping the job's status", async () => {
    const { service, states, logs } = provider()
    await states.ledger.createCryptoSessionStates({
      payment_session_id: "payses_1",
      status: "awaiting",
      tx_hash: HASH,
      payment_collection_id: "pay_col_1",
      cart_id: "cart_1",
    })
    await service.deletePayment({
      data: quote({ pending_tx: { hash: HASH, chain: "polygon", submitted_at: new Date(NOW).toISOString() } }) as unknown as Record<string, unknown>,
    })
    expect(logs[0]).toMatch(new RegExp(`^${ORPHANED_PREFIX}`))
    expect(states.byId("payses_1")).toMatchObject({ status: "awaiting", orphan: expect.objectContaining({ verified: false }) })
  })

  it("stays quiet for a plain quote, or a hash already known to be unable to pay", async () => {
    const { service, states, logs } = provider()
    await service.deletePayment({ data: quote() as unknown as Record<string, unknown> })
    await states.ledger.createCryptoSessionStates({ payment_session_id: "payses_1", status: "closed" })
    await service.deletePayment({
      data: quote({ pending_tx: { hash: HASH, chain: "polygon", submitted_at: "" } }) as unknown as Record<string, unknown>,
    })
    expect(logs).toEqual([])
  })

  it("never throws, so Medusa's deletion still goes through", async () => {
    const logs: string[] = []
    const service = new CryptoPaymentProviderService(
      {
        logger: { error: (m: string) => logs.push(m), warn: () => undefined } as never,
        cryptoOrphanDeps: {
          ledger: {
            listCryptoSessionStates: async () => {
              throw new Error("db down")
            },
          },
          collectionOf: async () => null,
          cartOf: async () => null,
        },
      } as never,
      {}
    )
    await expect(
      service.deletePayment({ data: verifiedQuote() as unknown as Record<string, unknown> })
    ).resolves.toBeDefined()
    expect(logs[0]).toMatch(new RegExp(`^${STAFF_ACTION_PREFIX}`))
  })
})

describe("B3: cart lock while a crypto payment is being confirmed", () => {
  const crypto = (data: Partial<CryptoSessionData>) => ({ provider_id: "pp_crypto_default", data: quote(data) as unknown as Record<string, unknown> })

  it("locks on a verified payment, a mined transfer, or a hash that can still pay", () => {
    expect(sessionLocksCart(crypto(verifiedQuote()), NOW)).toBe(true)
    expect(
      sessionLocksCart(
        crypto({ tx: { hash: HASH, chain: "polygon", status: "pending", confirmations: 1, required: 64, received: "1" } }),
        NOW
      )
    ).toBe(true)
    const pending = crypto({ pending_tx: { hash: HASH, chain: "polygon", submitted_at: "" } })
    expect(sessionLocksCart(pending, NOW + 44 * MIN)).toBe(true)
    // Past the stored deadline, an unmined hash can no longer pay: unlocked.
    expect(sessionLocksCart(pending, NOW + 46 * MIN)).toBe(false)
    expect(sessionLocksCart(crypto({}), NOW)).toBe(false)
    expect(sessionLocksCart({ provider_id: "pp_system_default", data: verifiedQuote() as never }, NOW)).toBe(false)
  })

  it("does not lock a completed cart", () => {
    const sessions = [crypto(verifiedQuote())]
    expect(cartIsLocked({ completed_at: null, payment_collection: { payment_sessions: sessions } }, NOW)).toBe(true)
    expect(cartIsLocked({ completed_at: new Date(), payment_collection: { payment_sessions: sessions } }, NOW)).toBe(false)
    expect(cartIsLocked(null, NOW)).toBe(false)
  })

  function request(id: string, graphResult: unknown[]) {
    const graph = jest.fn(async (_args: Record<string, unknown>) => ({ data: graphResult }))
    const req = {
      params: { id },
      scope: { resolve: () => ({ graph }) },
    } as unknown as MedusaRequest
    return { req, graph }
  }

  it("refuses cart mutations with the lock message", async () => {
    const { req, graph } = request("cart_1", [
      { id: "cart_1", completed_at: null, payment_collection: { payment_sessions: [crypto(verifiedQuote())] } },
    ])
    const next = jest.fn()
    await cryptoCartLock(req, {} as MedusaResponse, next)
    expect(graph.mock.calls[0][0]).toMatchObject({ entity: "cart", filters: { id: "cart_1" } })
    const error = next.mock.calls[0][0] as MedusaError
    expect(error).toBeInstanceOf(MedusaError)
    expect(error.type).toBe(MedusaError.Types.NOT_ALLOWED)
    expect(error.message).toBe(CART_LOCKED_MESSAGE)
  })

  it("lets an unlocked cart through", async () => {
    const { req } = request("cart_1", [
      { id: "cart_1", completed_at: null, payment_collection: { payment_sessions: [crypto({})] } },
    ])
    const next = jest.fn()
    await cryptoCartLock(req, {} as MedusaResponse, next)
    expect(next).toHaveBeenCalledWith()
  })

  it("refuses a new payment session on a locked payment collection", async () => {
    const { req, graph } = request("pay_col_1", [
      { id: "pay_col_1", cart: { completed_at: null }, payment_sessions: [crypto(verifiedQuote())] },
    ])
    const next = jest.fn()
    await cryptoPaymentCollectionLock(req, {} as MedusaResponse, next)
    expect(graph.mock.calls[0][0]).toMatchObject({ entity: "payment_collection" })
    expect((next.mock.calls[0][0] as Error).message).toBe(CART_LOCKED_MESSAGE)
  })

  it("covers the cart-changing store routes with exact (method-bound) matchers, never /complete", () => {
    const matchers = cryptoCartLockRoutes.map((r) => r.matcher)
    expect(matchers).toEqual(
      expect.arrayContaining([
        "/store/carts/:id",
        "/store/carts/:id/line-items",
        "/store/carts/:id/line-items/:line_id",
        "/store/carts/:id/promotions",
        "/store/carts/:id/shipping-methods",
        "/store/payment-collections/:id/payment-sessions",
      ])
    )
    expect(matchers.some((m) => String(m).includes("complete"))).toBe(false)
    expect(cryptoCartLockRoutes.every((r) => Array.isArray(r.methods) && r.methods.length > 0)).toBe(true)
  })
})

describe("B4: only an allow-list of session data reaches customers", () => {
  it("drops internal and unknown fields and the verification signature", () => {
    const data = {
      ...verifiedQuote(),
      completion_attempts: 3,
      completion_failed: { attempts: 3, last_error: "stack trace", at: "" },
      first_submitted_at: "2026-10-11T12:00:00Z",
      requote: true,
      something_client_sent: "x",
    }
    const view = publicSessionData(data) as Record<string, unknown>
    for (const key of ["completion_attempts", "completion_failed", "first_submitted_at", "requote", "something_client_sent", "session_id"]) {
      expect(view).not.toHaveProperty(key)
    }
    expect(view.verification).toEqual({ verified_at: new Date(NOW).toISOString() })
    expect(view).toMatchObject({ amount: "10004217", amount_display: "10.004217", address: WALLET, not_after: expect.any(String) })
    expect(view.tx).toMatchObject({ hash: HASH, status: "confirmed" })
  })
})
