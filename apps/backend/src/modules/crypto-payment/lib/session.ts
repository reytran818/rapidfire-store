import { ChainFamily, ChainId, CHAINS, getToken, isChainId, TokenId, TokenSpec } from "./chains"
import {
  buildPaymentUri,
  centsToTokenUnits,
  formatUnits,
  priceToScaled,
  usdToCents,
} from "./amounts"
import { CryptoConfig } from "./config"
import { fetchUsdPrice, FetchFn } from "./pricing"
import { isValidVerification, VerificationClaim } from "./signature"
import { allocateQuoteSlot, QuoteSlotLedger, QuoteSlotsExhaustedError } from "./slots"

/**
 * Allowed difference between our clock and block timestamps when deciding
 * whether a transaction was mined before the quote existed. EVM block times
 * track real time closely; Bitcoin block timestamps may legally drift by more
 * than an hour (miners set them, bounded only by median-time-past and +2 h),
 * so a Bitcoin payment sent right after quoting can carry an earlier time.
 * Every value must stay below SLOT_REUSE_COOLDOWN_MS (lib/slots.ts), so the
 * windows of two quotes that share an amount can never overlap.
 */
export const BLOCK_TIME_SKEW_MS: Record<ChainFamily, number> = {
  evm: 2 * 60 * 1000,
  bitcoin: 60 * 60 * 1000,
}

export function blockTimeSkewMs(chain: ChainId): number {
  return BLOCK_TIME_SKEW_MS[CHAINS[chain].family]
}

export type SessionTx = {
  hash: string
  chain: ChainId
  status: "pending" | "confirmed"
  confirmations: number
  required: number
  /** Raw amount seen on-chain, in the token's smallest unit. */
  received: string
  /** Block timestamp (ISO), once mined. */
  block_time?: string | null
}

export type CryptoSessionData = {
  session_id?: string
  chain: ChainId
  token: TokenId
  symbol: string
  decimals: number
  /** Receiving address (from env). */
  address: string
  /** ERC-20 contract the customer must pay in, when applicable. */
  contract_address: string | null
  /**
   * Exact amount to send, in the token's smallest unit. Includes the dust
   * offset; the transfer must match it exactly.
   */
  amount: string
  /** Same amount as a human-readable decimal string (dust included). */
  amount_display: string
  /** The unique offset added to this quote, in the token's smallest unit. */
  dust: string
  /** The same offset as a decimal string, e.g. "0.004217". */
  dust_display: string
  /** Order total in USD cents that this quote covers. */
  amount_usd_cents: string
  /** USD price per whole coin used for the quote (null for stablecoins). */
  price_usd: string | null
  required_confirmations: number
  quoted_at: string
  expires_at: string
  /**
   * Last accepted block time (ISO): expiry plus the late-payment grace in force
   * when the quote was made. Stored so a later config change cannot reopen a
   * quote whose amount has been released (see lib/slots.ts).
   */
  not_after: string
  payment_uri: string
  explorer_tx_url: string
  /** Customer-facing instructions to show next to the amount. */
  payment_notes: string[]
  tx: SessionTx | null
  /**
   * A hash the customer submitted before it appeared on-chain. Reserved in the
   * ledger for this session but not trusted; the background job verifies it.
   */
  pending_tx?: { hash: string; chain: ChainId; submitted_at: string } | null
  // Job bookkeeping (first submission time, completion attempts and failures,
  // orphan reports) lives in the crypto_session_state ledger table, not here:
  // session data is readable through the store cart API.
  verification: { signature: string; verified_at: string } | null
  /** Always null: written so a client-sent `reference` never reaches an email (see withServerDisplayFields). */
  reference?: null
}

export class CryptoQuoteError extends Error {}

export function paymentNotes(token: TokenSpec, chain: ChainId): string[] {
  const notes = [
    "Send exactly the amount shown, including the last digits: they identify your order. " +
      "A different amount, even slightly more, is not matched automatically.",
    "If your exchange deducts a withdrawal fee, add it so the exact amount arrives.",
  ]
  if (token.kind === "native" && CHAINS[chain].family === "evm") {
    notes.push(
      `Send ${token.symbol} from a regular wallet. ${token.symbol} sent by a smart-contract wallet ` +
        "or an exchange batch payout (an internal transfer) cannot be detected and is not credited automatically."
    )
  }
  return notes
}

/** Builds a fresh quote. Throws CryptoQuoteError when the option is unavailable. */
export async function buildQuote(args: {
  config: CryptoConfig
  chain: ChainId
  token: TokenId
  /** Order total in major units (e.g. "29.99"). */
  totalUsd: string
  sessionId: string
  /** The session's payment collection, so a replacement session keeps its amount. */
  collectionId?: string | null
  /** Ledger used to reserve the unique exact amount. */
  slots: QuoteSlotLedger
  fetchFn?: FetchFn
  now?: () => number
  random?: (maxExclusive: number) => number
}): Promise<CryptoSessionData> {
  const { config, chain, token: tokenId, totalUsd, sessionId } = args
  const now = args.now ?? Date.now
  const address = config.wallets[chain]
  const token = getToken(chain, tokenId)
  if (!address || !token) {
    throw new CryptoQuoteError(`Crypto payment with ${tokenId} on ${chain} is not available`)
  }

  let cents: bigint
  try {
    cents = usdToCents(totalUsd)
  } catch {
    throw new CryptoQuoteError("Invalid order total")
  }

  const price = async (): Promise<{ baseUnits: bigint; priceUsd: string | null }> => {
    let priceScaled: bigint | undefined
    let priceUsd: string | null = null
    if (!token.usdPegged) {
      try {
        const usd = await fetchUsdPrice(token, config.cmcApiKey, args.fetchFn, now)
        priceScaled = priceToScaled(usd)
        priceUsd = usd.toString()
      } catch (error) {
        throw new CryptoQuoteError(
          `Unable to price ${token.symbol} right now: ${(error as Error).message}`
        )
      }
    }
    try {
      return { baseUnits: centsToTokenUnits(cents, token, priceScaled), priceUsd }
    } catch (error) {
      throw new CryptoQuoteError((error as Error).message)
    }
  }

  let slot
  try {
    slot = await allocateQuoteSlot(
      {
        chain,
        token,
        address,
        usdCents: cents,
        sessionId,
        collectionId: args.collectionId ?? null,
        ttlMs: config.quoteTtlMinutes * 60_000,
        graceMs: config.lateGraceMinutes * 60_000,
        now: now(),
        price,
        random: args.random,
      },
      args.slots
    )
  } catch (error) {
    if (error instanceof CryptoQuoteError || error instanceof QuoteSlotsExhaustedError) {
      throw new CryptoQuoteError(error.message)
    }
    throw new CryptoQuoteError(`Unable to reserve a payment amount: ${(error as Error).message}`)
  }

  return {
    session_id: sessionId,
    chain,
    token: token.id,
    symbol: token.symbol,
    decimals: token.decimals,
    address,
    contract_address: token.contract ?? null,
    amount: slot.amount.toString(),
    amount_display: formatUnits(slot.amount, token.decimals),
    dust: slot.dust.toString(),
    dust_display: formatUnits(slot.dust, token.decimals),
    amount_usd_cents: cents.toString(),
    price_usd: slot.priceUsd,
    required_confirmations: config.confirmations[chain],
    quoted_at: new Date(slot.quotedAt).toISOString(),
    expires_at: new Date(slot.expiresAt).toISOString(),
    not_after: new Date(slot.notAfter).toISOString(),
    payment_uri: buildPaymentUri({ chain, token, address, amountRaw: slot.amount }),
    explorer_tx_url: CHAINS[chain].explorerTxUrl,
    payment_notes: paymentNotes(token, chain),
    // Explicit nulls: session data is merged with what the client sent when the
    // session was created, so every server-owned field is overwritten here.
    tx: null,
    pending_tx: null,
    verification: null,
  }
}

/**
 * Re-derives the display fields from the quote itself on every provider
 * write: `amount_display` from `amount` + `decimals` (the exact amount the
 * verification signed), `payment_notes` from the chain and token, and
 * `reference` = null. Medusa stores `{ ...client data, ...provider data }`
 * when a session is created, so only keys the provider returns are
 * server-owned. Data that is not a readable quote keeps its values (and
 * still gets `reference: null`).
 */
export function withServerDisplayFields<T extends Record<string, unknown>>(
  data: T
): T & { reference: null } {
  const out: Record<string, unknown> = { ...data, reference: null }
  const chain = data.chain
  const decimals = data.decimals
  if (typeof data.amount === "string" && /^\d+$/.test(data.amount) && typeof decimals === "number") {
    out.amount_display = formatUnits(BigInt(data.amount), decimals)
  }
  const token = isChainId(chain) ? getToken(chain, data.token) : undefined
  if (token && isChainId(chain)) {
    out.payment_notes = paymentNotes(token, chain)
  }
  return out as T & { reference: null }
}

/**
 * The block-time window a paying transaction must fall in: not before the
 * quote was made (minus the chain's clock skew), not after the `not_after`
 * stored with the quote. Never recomputed from current config. Returns null
 * for a quote without a stored deadline (it cannot be paid; quote again).
 */
export function acceptanceWindow(
  data: Pick<CryptoSessionData, "chain" | "quoted_at"> & { not_after?: string | null }
): { notBefore: number; notAfter: number } | null {
  const quoted = Date.parse(data.quoted_at)
  const notAfter = data.not_after ? Date.parse(data.not_after) : NaN
  if (!Number.isFinite(quoted) || !Number.isFinite(notAfter) || !(data.chain in CHAINS)) {
    return null
  }
  return { notBefore: quoted - blockTimeSkewMs(data.chain), notAfter }
}

export function claimFor(data: CryptoSessionData, txHash: string): VerificationClaim {
  return {
    session_id: data.session_id ?? "",
    chain: data.chain,
    token: data.token,
    address: data.address,
    amount: data.amount,
    tx_hash: txHash,
  }
}

/** True when the stored data holds a verification signed by this server. */
export function hasValidVerification(
  data: Partial<CryptoSessionData> | undefined,
  secret: string | undefined
): boolean {
  if (!data || !data.tx || !data.verification || !data.session_id || !data.chain) {
    return false
  }
  if (data.tx.status !== "confirmed") {
    return false
  }
  return isValidVerification(
    secret,
    claimFor(data as CryptoSessionData, data.tx.hash),
    data.verification.signature
  )
}
