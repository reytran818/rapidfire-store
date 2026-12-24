import { randomInt } from "crypto"
import { roundUpToStep } from "./amounts"
import { ChainId, TokenSpec } from "./chains"

/**
 * After a quote can no longer be paid (its stored `not_after`), its exact
 * amount stays reserved for this long before another quote may use it. A new
 * quote's window starts at its quote time minus the chain's block-time skew
 * (lib/session.ts BLOCK_TIME_SKEW_MS, at most 1 h for Bitcoin), so as long as
 * this cooldown is longer than every skew, the windows of two quotes that
 * share an amount never overlap and one transfer can match only one of them.
 */
export const SLOT_REUSE_COOLDOWN_MS = 2 * 60 * 60 * 1000

/** Insert attempts before giving up when concurrent quotes keep colliding. */
const MAX_INSERT_ATTEMPTS = 5

export type QuoteSlotRow = {
  id: string
  chain: string
  token: string
  address: string
  amount: string
  dust: string
  usd_cents: string
  price_usd: string | null
  payment_session_id: string
  payment_collection_id: string | null
  quoted_at: Date | string
  expires_at: Date | string
  /** Last accepted block time for the quote; null on rows from before it was stored. */
  not_after?: Date | string | null
  hold_until: Date | string
}

/** The slice of the ledger service the allocation needs. */
export type QuoteSlotLedger = {
  listCryptoQuoteSlots(filter: Record<string, unknown>): Promise<QuoteSlotRow[]>
  createCryptoQuoteSlots(data: Record<string, unknown>): Promise<QuoteSlotRow>
  updateCryptoQuoteSlots(data: Record<string, unknown>): Promise<unknown>
  deleteCryptoQuoteSlots(ids: string | string[]): Promise<unknown>
}

export type SlotRequest = {
  chain: ChainId
  token: TokenSpec
  address: string
  usdCents: bigint
  sessionId: string
  /** The session's payment collection (one per cart), when known. */
  collectionId: string | null
  ttlMs: number
  graceMs: number
  now: number
  /** Prices the order; only called when a fresh amount is needed. */
  price: () => Promise<{ baseUnits: bigint; priceUsd: string | null }>
  /** Uniform integer in [0, maxExclusive). Injectable for tests. */
  random?: (maxExclusive: number) => number
}

export type SlotResult = {
  amount: bigint
  dust: bigint
  priceUsd: string | null
  quotedAt: number
  expiresAt: number
  /** Last accepted block time, fixed at quote time (expiry + grace). */
  notAfter: number
  /** True when an amount already promised to this cart was kept. */
  reused: boolean
}

/** Every open quote on this wallet and token already uses all dust values. */
export class QuoteSlotsExhaustedError extends Error {}

const toTime = (value: Date | string): number =>
  value instanceof Date ? value.getTime() : Date.parse(value)

export const holdUntil = (notAfter: number): number => notAfter + SLOT_REUSE_COOLDOWN_MS

/**
 * Picks the exact amount for a quote and reserves it in the ledger.
 *
 * - An amount this cart was already quoted (same session, or an earlier
 *   session of the same payment collection) for the same token and total is
 *   kept, so a customer who already sent it is not stranded by a refreshed or
 *   replaced session. Stablecoin quotes get a new expiry; native-coin quotes
 *   are kept only while the original price quote is still valid.
 * - Otherwise a random dust value is chosen among those not used by any other
 *   held quote for the same chain, token and address. The ledger's unique
 *   index on (chain, token, address, amount) makes this hold under
 *   concurrent requests: a losing insert simply tries another value.
 */
export async function allocateQuoteSlot(
  req: SlotRequest,
  ledger: QuoteSlotLedger
): Promise<SlotResult> {
  const { chain, token, address, usdCents, sessionId, collectionId, now } = req
  const random = req.random ?? ((max: number) => randomInt(max))
  const key = { chain, token: token.id, address }

  const rows = await ledger.listCryptoQuoteSlots(key)
  const stale = rows.filter((r) => toTime(r.hold_until) < now).map((r) => r.id)
  if (stale.length) {
    await ledger.deleteCryptoQuoteSlots(stale)
  }
  const live = rows.filter((r) => toTime(r.hold_until) >= now)

  const cents = usdCents.toString()
  const ownedByCart = (r: QuoteSlotRow) =>
    r.payment_session_id === sessionId ||
    (collectionId !== null && r.payment_collection_id === collectionId)
  const reusable = live
    .filter(
      (r) =>
        ownedByCart(r) &&
        r.usd_cents === cents &&
        (token.usdPegged || toTime(r.expires_at) > now)
    )
    // This session's own slot first, then the most recent quote.
    .sort((a, b) => {
      const own = Number(b.payment_session_id === sessionId) - Number(a.payment_session_id === sessionId)
      return own || toTime(b.quoted_at) - toTime(a.quoted_at)
    })[0]

  if (reusable) {
    // A stablecoin quote gets a new expiry (a new promise, with today's grace).
    // A native quote keeps its price, expiry and stored deadline.
    let expiresAt: number
    let notAfter: number
    if (token.usdPegged) {
      expiresAt = now + req.ttlMs
      notAfter = expiresAt + req.graceMs
    } else {
      expiresAt = toTime(reusable.expires_at)
      notAfter = reusable.not_after ? toTime(reusable.not_after) : expiresAt + req.graceMs
    }
    await ledger.updateCryptoQuoteSlots({
      id: reusable.id,
      payment_session_id: sessionId,
      payment_collection_id: collectionId ?? reusable.payment_collection_id,
      expires_at: new Date(expiresAt),
      not_after: new Date(notAfter),
      hold_until: new Date(Math.max(holdUntil(notAfter), toTime(reusable.hold_until))),
    })
    return {
      amount: BigInt(reusable.amount),
      dust: BigInt(reusable.dust),
      priceUsd: reusable.price_usd,
      quotedAt: toTime(reusable.quoted_at),
      expiresAt,
      notAfter,
      reused: true,
    }
  }

  const { baseUnits, priceUsd } = await req.price()
  const step = token.dust.step
  const base = roundUpToStep(baseUnits, step)
  const taken = new Set(live.map((r) => r.amount))
  const free: bigint[] = []
  for (let d = 1; d <= token.dust.max; d++) {
    const dust = BigInt(d) * step
    if (!taken.has((base + dust).toString())) {
      free.push(dust)
    }
  }

  const expiresAt = now + req.ttlMs
  const notAfter = expiresAt + req.graceMs
  let lastError: unknown
  for (let attempt = 0; attempt < MAX_INSERT_ATTEMPTS && free.length > 0; attempt++) {
    const [dust] = free.splice(random(free.length), 1)
    const amount = base + dust
    try {
      await ledger.createCryptoQuoteSlots({
        ...key,
        amount: amount.toString(),
        dust: dust.toString(),
        usd_cents: cents,
        price_usd: priceUsd,
        payment_session_id: sessionId,
        payment_collection_id: collectionId,
        quoted_at: new Date(now),
        expires_at: new Date(expiresAt),
        not_after: new Date(notAfter),
        hold_until: new Date(holdUntil(notAfter)),
      })
      return { amount, dust, priceUsd, quotedAt: now, expiresAt, notAfter, reused: false }
    } catch (error) {
      // Most likely a concurrent quote took the same amount: try another.
      lastError = error
    }
  }
  if (lastError) {
    throw lastError
  }
  throw new QuoteSlotsExhaustedError(
    `Too many open ${token.symbol} payments right now; try again in a few minutes or choose another option`
  )
}
