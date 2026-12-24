import { getToken } from "../lib/chains"
import {
  allocateQuoteSlot,
  QuoteSlotLedger,
  QuoteSlotRow,
  QuoteSlotsExhaustedError,
  SLOT_REUSE_COOLDOWN_MS,
  SlotRequest,
} from "../lib/slots"

const WALLET = "0x1111111111111111111111111111111111111111"
const NOW = Date.parse("2026-10-11T12:00:00Z")
const MIN = 60_000
const usdc = getToken("polygon", "usdc")!
const usdt = getToken("polygon", "usdt")!
const pol = getToken("polygon", "pol")!
const btc = getToken("bitcoin", "btc")!

/** In-memory ledger that enforces the unique (chain, token, address, amount) index. */
function memoryLedger() {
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

const request = (over: Partial<SlotRequest> = {}): SlotRequest => ({
  chain: "polygon",
  token: usdc,
  address: WALLET,
  usdCents: BigInt(999),
  sessionId: "payses_1",
  collectionId: "pay_col_1",
  ttlMs: 30 * MIN,
  graceMs: 15 * MIN,
  now: NOW,
  price: async () => ({ baseUnits: BigInt(9_990_000), priceUsd: null }),
  ...over,
})

describe("allocateQuoteSlot", () => {
  it("adds 1 to 9,999 micro-units of dust to a stablecoin quote and reserves it", async () => {
    const { rows, ledger } = memoryLedger()
    const slot = await allocateQuoteSlot(request(), ledger)
    expect(slot.dust).toBeGreaterThanOrEqual(BigInt(1))
    expect(slot.dust).toBeLessThanOrEqual(BigInt(9999))
    expect(slot.amount).toBe(BigInt(9_990_000) + slot.dust)
    expect(slot.expiresAt).toBe(NOW + 30 * MIN)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ amount: slot.amount.toString(), payment_session_id: "payses_1" })
    expect((rows[0].hold_until as Date).getTime()).toBe(NOW + 45 * MIN + SLOT_REUSE_COOLDOWN_MS)
  })

  it("never gives two open quotes on the same wallet and token the same amount, even when the random pick collides", async () => {
    const { rows, ledger } = memoryLedger()
    const alwaysFirst = () => 0
    const amounts = new Set<string>()
    for (let i = 0; i < 25; i++) {
      const slot = await allocateQuoteSlot(
        request({ sessionId: `payses_${i}`, collectionId: `pay_col_${i}`, random: alwaysFirst }),
        ledger
      )
      amounts.add(slot.amount.toString())
    }
    expect(amounts.size).toBe(25)
    expect(rows).toHaveLength(25)
  })

  it("retries with another amount when a concurrent quote wins the insert", async () => {
    const { rows, ledger } = memoryLedger()
    const realCreate = ledger.createCryptoQuoteSlots
    let raced = false
    ledger.createCryptoQuoteSlots = async (data) => {
      if (!raced) {
        raced = true
        // Another request inserts the same amount between our read and insert.
        await realCreate({ ...data, payment_session_id: "payses_other" })
      }
      return realCreate(data)
    }
    const slot = await allocateQuoteSlot(request(), ledger)
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map((r) => r.amount)).size).toBe(2)
    expect(rows.find((r) => r.payment_session_id === "payses_1")?.amount).toBe(slot.amount.toString())
  })

  it("does not collide across different order totals", async () => {
    const { ledger } = memoryLedger()
    const a = await allocateQuoteSlot(request({ random: () => 9998 }), ledger) // 9.99 + 0.009999
    const b = await allocateQuoteSlot(
      request({
        sessionId: "payses_2",
        collectionId: "pay_col_2",
        usdCents: BigInt(1000),
        price: async () => ({ baseUnits: BigInt(10_000_000), priceUsd: null }),
        random: () => 0,
      }),
      ledger
    )
    expect(a.amount).toBe(BigInt(9_999_999))
    expect(b.amount).toBe(BigInt(10_000_001))
  })

  it("keeps amounts separate per token: USDC and USDT may share a value", async () => {
    const { ledger } = memoryLedger()
    const a = await allocateQuoteSlot(request({ random: () => 0 }), ledger)
    const b = await allocateQuoteSlot(
      request({ token: usdt, sessionId: "payses_2", collectionId: "pay_col_2", random: () => 0 }),
      ledger
    )
    expect(a.amount).toBe(b.amount)
  })

  it("refuses to quote when every dust value is taken", async () => {
    const { rows, ledger } = memoryLedger()
    for (let d = 1; d <= btc.dust.max; d++) {
      rows.push({
        id: `cqs_x${d}`,
        chain: "bitcoin",
        token: "btc",
        address: "bc1qwallet",
        amount: (BigInt(166_667) + BigInt(d)).toString(),
        dust: String(d),
        usd_cents: "10000",
        price_usd: "60000",
        payment_session_id: `payses_x${d}`,
        payment_collection_id: `pay_col_x${d}`,
        quoted_at: new Date(NOW),
        expires_at: new Date(NOW + 30 * MIN),
        hold_until: new Date(NOW + 120 * MIN),
      })
    }
    await expect(
      allocateQuoteSlot(
        request({
          chain: "bitcoin",
          token: btc,
          address: "bc1qwallet",
          usdCents: BigInt(10000),
          price: async () => ({ baseUnits: BigInt(166_667), priceUsd: "60000" }),
        }),
        ledger
      )
    ).rejects.toBeInstanceOf(QuoteSlotsExhaustedError)
  })

  it("frees amounts once their hold has passed", async () => {
    const { rows, ledger } = memoryLedger()
    await allocateQuoteSlot(request({ random: () => 0 }), ledger)
    const later = NOW + 30 * MIN + 15 * MIN + SLOT_REUSE_COOLDOWN_MS + 1
    const again = await allocateQuoteSlot(
      request({ sessionId: "payses_2", collectionId: "pay_col_2", now: later, random: () => 0 }),
      ledger
    )
    expect(again.amount).toBe(BigInt(9_990_001))
    expect(rows).toHaveLength(1)
    expect(rows[0].payment_session_id).toBe("payses_2")
  })

  it("keeps the same amount and original quote time when the same cart re-quotes the same stablecoin total", async () => {
    const { rows, ledger } = memoryLedger()
    const first = await allocateQuoteSlot(request(), ledger)
    // Session replaced (e.g. the customer switched payment method and back).
    const later = NOW + 40 * MIN
    const second = await allocateQuoteSlot(request({ sessionId: "payses_9", now: later }), ledger)
    expect(second).toMatchObject({ amount: first.amount, quotedAt: NOW, expiresAt: later + 30 * MIN, reused: true })
    expect(rows).toHaveLength(1)
    expect(rows[0].payment_session_id).toBe("payses_9")
  })

  it("never reuses another cart's amount", async () => {
    const { ledger } = memoryLedger()
    const first = await allocateQuoteSlot(request({ random: () => 0 }), ledger)
    const other = await allocateQuoteSlot(
      request({ sessionId: "payses_2", collectionId: "pay_col_2", random: () => 0 }),
      ledger
    )
    expect(other.reused).toBe(false)
    expect(other.amount).not.toBe(first.amount)
  })

  it("re-prices native coins once the old quote expired, and rounds them to a readable step", async () => {
    const { ledger } = memoryLedger()
    const price = jest.fn(async () => ({ baseUnits: BigInt("25000000000000000001"), priceUsd: "0.4" }))
    const first = await allocateQuoteSlot(request({ token: pol, usdCents: BigInt(1000), price, random: () => 0 }), ledger)
    // Rounded up to whole micro-POL, plus one micro-POL of dust.
    expect(first.amount).toBe(BigInt("25000002000000000000"))
    const stillValid = await allocateQuoteSlot(
      request({ token: pol, usdCents: BigInt(1000), price, now: NOW + 10 * MIN }),
      ledger
    )
    expect(stillValid).toMatchObject({ amount: first.amount, expiresAt: first.expiresAt, reused: true })
    expect(price).toHaveBeenCalledTimes(1)
    const expired = await allocateQuoteSlot(
      request({ token: pol, usdCents: BigInt(1000), price, now: NOW + 31 * MIN }),
      ledger
    )
    expect(expired.reused).toBe(false)
    expect(price).toHaveBeenCalledTimes(2)
  })
})
