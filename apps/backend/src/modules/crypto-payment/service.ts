import { assertCryptoPaymentsEnabled, CRYPTO_UNAVAILABLE_MESSAGE } from "../../lib/crypto-payments"
import { container as appContainer } from "@medusajs/framework"
import {
  AbstractPaymentProvider,
  ContainerRegistrationKeys,
  MathBN,
  MedusaError,
  Modules,
  PaymentActions,
  PaymentSessionStatus,
} from "@medusajs/framework/utils"
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  Logger,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types"
import { usdToCents } from "./lib/amounts"
import { isChainId, TokenId } from "./lib/chains"
import {
  CryptoConfig,
  getPaymentOptions,
  loadCryptoConfig,
  pickDefaultOption,
} from "./lib/config"
import {
  buildQuote,
  CryptoQuoteError,
  CryptoSessionData,
  hasValidVerification,
  withServerDisplayFields,
} from "./lib/session"
import { ORPHANED_PREFIX, STAFF_ACTION_PREFIX } from "./lib/recheck"
import type { QuoteSlotLedger } from "./lib/slots"
import { findState, SessionStateLedger, upsertState } from "./lib/state"
import { CRYPTO_LEDGER_MODULE } from "./ledger"

type Options = Record<string, unknown>

/** What a quote needs besides config: the amount ledger and the session's cart. */
export type QuoteDeps = {
  slots: QuoteSlotLedger
  collectionOf(sessionId: string): Promise<string | null>
}

type Dependencies = { logger?: Logger; cryptoQuoteDeps?: QuoteDeps }

export const CRYPTO_PROVIDER_IDENTIFIER = "crypto"

export const CRYPTO_CANCEL_REFUSED_MESSAGE =
  "A crypto payment cannot be canceled: the coins were already received. Capture it and refund it instead."

class CryptoPaymentProviderService extends AbstractPaymentProvider<Options> {
  static identifier = CRYPTO_PROVIDER_IDENTIFIER

  protected config_: CryptoConfig
  protected logger_?: Logger
  protected container_: Dependencies

  constructor(container: Dependencies, options: Options) {
    super(container, options)
    this.container_ = container
    this.logger_ = container.logger
    this.config_ = loadCryptoConfig(process.env)
    for (const problem of this.config_.problems) {
      this.logger_?.warn(`[crypto-payment] ${problem}`)
    }
    if (getPaymentOptions(this.config_).length === 0) {
      this.logger_?.warn(
        "[crypto-payment] no chain is fully configured; the provider will refuse to initiate payments"
      )
    }
  }

  /**
   * Payment providers only see the payment module's container. The amount
   * ledger lives in the cryptoLedger module, so it is taken from the module's
   * container when it is listed there (module `dependencies`) and otherwise
   * from the application container. Quoting fails closed without it.
   */
  protected resolve_<T>(key: string): T | undefined {
    try {
      const local = (this.container_ as Record<string, unknown>)[key] as T | undefined
      if (local) {
        return local
      }
    } catch {
      // Not registered in the module container.
    }
    try {
      return appContainer.resolve<T>(key, { allowUnregistered: true }) ?? undefined
    } catch {
      return undefined
    }
  }

  protected quoteDeps_(): QuoteDeps {
    const resolve = <T>(key: string): T | undefined => this.resolve_<T>(key)
    const injected = resolve<QuoteDeps>("cryptoQuoteDeps")
    if (injected) {
      return injected
    }
    const slots = resolve<QuoteSlotLedger>(CRYPTO_LEDGER_MODULE)
    if (!slots) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "Crypto payments are temporarily unavailable"
      )
    }
    const payments = resolve<{
      retrievePaymentSession(
        id: string,
        config: { select: string[] }
      ): Promise<{ payment_collection_id?: string | null }>
    }>(Modules.PAYMENT)
    return {
      slots,
      collectionOf: async (sessionId) => {
        try {
          const session = await payments?.retrievePaymentSession(sessionId, {
            select: ["id", "payment_collection_id"],
          })
          return session?.payment_collection_id ?? null
        } catch {
          return null
        }
      },
    }
  }

  /** Builds a quote for the chain/token the client asked for (or the default). */
  protected async quote_(args: {
    amount: InitiatePaymentInput["amount"]
    currency_code: string
    data?: Record<string, unknown>
    sessionId?: string
  }): Promise<CryptoSessionData> {
    assertCryptoPaymentsEnabled()
    const options = getPaymentOptions(this.config_)
    if (options.length === 0) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        CRYPTO_UNAVAILABLE_MESSAGE,
        "shopper_refusal"
      )
    }
    if (args.currency_code.toLowerCase() !== "usd") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Crypto payments only support USD orders",
        "shopper_refusal"
      )
    }

    const requestedChain = args.data?.chain
    const requestedToken = args.data?.token
    let choice = pickDefaultOption(options)
    if (requestedChain !== undefined || requestedToken !== undefined) {
      choice = options.find(
        (o) =>
          isChainId(requestedChain) && o.chain === requestedChain && o.token === requestedToken
      )
      if (!choice) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "That crypto payment option is not available. Please choose another.",
          "shopper_refusal"
        )
      }
    }
    if (!choice) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CRYPTO_UNAVAILABLE_MESSAGE, "shopper_refusal")
    }

    if (!args.sessionId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "A crypto quote needs its payment session id"
      )
    }
    const totalUsd = MathBN.convert(args.amount).toFixed()
    const deps = this.quoteDeps_()
    try {
      return await buildQuote({
        config: this.config_,
        chain: choice.chain,
        token: choice.token as TokenId,
        totalUsd,
        sessionId: args.sessionId,
        collectionId: await deps.collectionOf(args.sessionId),
        slots: deps.slots,
      })
    } catch (error) {
      if (error instanceof CryptoQuoteError) {
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, error.message)
      }
      throw error
    }
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const sessionId =
      (typeof input.data?.session_id === "string" ? input.data.session_id : undefined) ??
      input.context?.idempotency_key
    const quote = await this.quote_({
      amount: input.amount,
      currency_code: input.currency_code,
      data: input.data,
      sessionId,
    })
    return {
      id: `crypto_${sessionId ?? quote.quoted_at}`,
      data: withServerDisplayFields(quote as unknown as Record<string, unknown>),
      status: PaymentSessionStatus.PENDING,
    }
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const previous = (input.data ?? {}) as Partial<CryptoSessionData> & { requote?: boolean }
    const sessionId =
      typeof previous.session_id === "string" ? previous.session_id : input.context?.idempotency_key

    // Server-side updates that only attach a transaction (or record job state)
    // pass the existing quote back unchanged. Anything else (new total, new
    // chain/token, explicit `requote`, or an address that is not the configured
    // wallet) is re-quoted. Re-quoting the same cart total on the same token
    // keeps the same exact amount (see lib/slots.ts).
    if (this.isCurrentQuote_(previous, input)) {
      const { requote: _requote, ...kept } = previous
      return {
        data: withServerDisplayFields(kept as Record<string, unknown>),
        status: PaymentSessionStatus.PENDING,
      }
    }

    const quote = await this.quote_({
      amount: input.amount,
      currency_code: input.currency_code,
      data: previous,
      sessionId,
    })
    return {
      data: withServerDisplayFields(quote as unknown as Record<string, unknown>),
      status: PaymentSessionStatus.PENDING,
    }
  }

  protected isCurrentQuote_(
    previous: Partial<CryptoSessionData> & { requote?: boolean },
    input: UpdatePaymentInput
  ): boolean {
    if (previous.requote === true || !previous.chain || !previous.token || !previous.amount) {
      return false
    }
    let sameTotal = false
    try {
      const cents = usdToCents(MathBN.convert(input.amount).toFixed())
      sameTotal = previous.amount_usd_cents === cents.toString()
    } catch {
      return false
    }
    if (!sameTotal) {
      return false
    }
    // A submitted or verified payment is bound to this exact quote: a config
    // change must never silently replace it.
    if (previous.tx || previous.pending_tx || previous.verification) {
      return true
    }
    // Quotes from before per-quote dust existed get a unique amount.
    if (!previous.dust) {
      return false
    }
    if (!isChainId(previous.chain) || previous.address !== this.config_.wallets[previous.chain]) {
      return false
    }
    return getPaymentOptions(this.config_).some(
      (o) => o.chain === previous.chain && o.token === previous.token
    )
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const data = (input.data ?? {}) as Partial<CryptoSessionData>
    const sessionMatches =
      !input.context?.idempotency_key || data.session_id === input.context.idempotency_key
    const verified = sessionMatches && hasValidVerification(data, this.config_.signingSecret)
    return {
      // Medusa copies this data onto the payment, which order emails read.
      data: withServerDisplayFields((input.data ?? {}) as Record<string, unknown>),
      status: verified ? PaymentSessionStatus.AUTHORIZED : PaymentSessionStatus.PENDING,
    }
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const data = (input.data ?? {}) as Partial<CryptoSessionData>
    return {
      data: input.data,
      status: hasValidVerification(data, this.config_.signingSecret)
        ? PaymentSessionStatus.AUTHORIZED
        : PaymentSessionStatus.PENDING,
    }
  }

  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    return { data: input.data }
  }

  // The funds are already in the store wallet once the transaction is verified,
  // so capturing only records the fact.
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    return { data: input.data }
  }

  /**
   * Medusa deletes a payment session when the cart total changes or another
   * payment method is chosen. A session that holds a submitted or verified
   * transaction must not disappear silently: log it for staff and record it on
   * the session's crypto_session_state row (orphaned_at / orphan). Never
   * throws, so the deletion itself is not blocked; the cart-lock middleware
   * (lib/cart-lock.ts) is what prevents most of these deletions.
   */
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    const data = (input.data ?? {}) as Partial<CryptoSessionData>
    if (data.tx || data.pending_tx || data.verification) {
      try {
        await this.reportOrphan_(data)
      } catch (error) {
        this.logger_?.error(
          `${STAFF_ACTION_PREFIX}: crypto payment session ${data.session_id ?? "unknown"} holding ` +
            `transaction ${data.tx?.hash ?? data.pending_tx?.hash ?? "?"} was deleted and could not ` +
            `be recorded: ${(error as Error).message}`
        )
      }
    }
    return { data: input.data }
  }

  protected async reportOrphan_(data: Partial<CryptoSessionData>): Promise<void> {
    const deps = this.orphanDeps_()
    const sessionId = typeof data.session_id === "string" ? data.session_id : null
    const row = sessionId && deps.ledger ? await findState(deps.ledger, sessionId) : null
    if (row && (row.status === "closed" || row.status === "completed")) {
      // The tracked hash can never pay this session, or its order exists.
      return
    }
    const hash = data.tx?.hash ?? data.pending_tx?.hash ?? row?.tx_hash ?? null
    const verified = hasValidVerification(data, this.config_.signingSecret)
    // A mined transfer of the exact amount (`tx`) is a payment even before it
    // has every confirmation.
    const paid = verified || Boolean(data.tx)
    const collectionId =
      row?.payment_collection_id ?? (sessionId ? await deps.collectionOf(sessionId) : null)
    const cartId = row?.cart_id ?? (collectionId ? await deps.cartOf(collectionId) : null)
    const nowIso = new Date().toISOString()

    this.logger_?.error(
      `${paid ? STAFF_ACTION_PREFIX : ORPHANED_PREFIX}: crypto payment session ${sessionId ?? "unknown"} ` +
        `was deleted (cart total changed or another payment method chosen). Cart ${cartId ?? "unknown"}, ` +
        `payment collection ${collectionId ?? "unknown"}, ${data.chain ?? "?"} ${data.token ?? ""} ` +
        `transaction ${hash ?? "?"}, amount ${data.amount ?? "?"} (${data.amount_display ?? "?"} ` +
        `${data.symbol ?? ""}), ${verified ? "verified" : paid ? "mined, awaiting confirmations" : "not seen on-chain yet"}. ` +
        "No order will be created for it automatically."
    )

    if (!sessionId || !deps.ledger) {
      return
    }
    await upsertState(
      deps.ledger,
      sessionId,
      {
        // Status is left to the re-check job, which marks the row "orphaned"
        // once it sees the session is really gone. A row created here is
        // made visible to it.
        ...(row
          ? {}
          : {
              status: verified ? "verified" : data.tx ? "confirming" : "awaiting",
              first_submitted_at: nowIso,
            }),
        payment_collection_id: collectionId,
        cart_id: cartId,
        chain: data.chain ?? row?.chain ?? null,
        tx_hash: hash,
        amount: data.amount ?? row?.amount ?? null,
        orphaned_at: nowIso,
        orphan: {
          reported_by: "deletePayment",
          verified,
          mined: Boolean(data.tx),
          chain: data.chain ?? null,
          token: data.token ?? null,
          address: data.address ?? null,
          tx_hash: hash,
          amount: data.amount ?? null,
          amount_display: data.amount_display ?? null,
          payment_collection_id: collectionId,
          cart_id: cartId,
        },
      },
      row
    )
  }

  protected orphanDeps_(): {
    ledger?: SessionStateLedger
    collectionOf(sessionId: string): Promise<string | null>
    cartOf(collectionId: string): Promise<string | null>
  } {
    const injected = this.resolve_<{
      ledger?: SessionStateLedger
      collectionOf(sessionId: string): Promise<string | null>
      cartOf(collectionId: string): Promise<string | null>
    }>("cryptoOrphanDeps")
    if (injected) {
      return injected
    }
    const query = this.resolve_<{
      graph(args: Record<string, unknown>): Promise<{ data: unknown[] }>
    }>(ContainerRegistrationKeys.QUERY)
    let collectionOf: (sessionId: string) => Promise<string | null> = async () => null
    try {
      collectionOf = this.quoteDeps_().collectionOf
    } catch {
      // Ledger unavailable: ids are looked up through the query below only.
    }
    return {
      ledger: this.resolve_<SessionStateLedger>(CRYPTO_LEDGER_MODULE),
      collectionOf,
      cartOf: async (collectionId) => {
        try {
          const { data } = (await query?.graph({
            entity: "payment_collection",
            fields: ["id", "cart.id"],
            filters: { id: collectionId },
          })) ?? { data: [] }
          return (data[0] as { cart?: { id?: string } | null } | undefined)?.cart?.id ?? null
        } catch {
          return null
        }
      },
    }
  }

  /**
   * A crypto payment only exists once the transfer was verified on-chain: the
   * coins are already in the store wallet and there is nothing to void. So a
   * stored payment is never canceled: this throws, and the payment module then
   * leaves `canceled_at` unset (PaymentModuleService.cancelPayment calls the
   * provider before writing it).
   *
   * Why: when completeCartWorkflow fails after authorizePaymentSessionStep,
   * that step's compensation calls cancelPayment. Medusa would mark the payment
   * canceled while the session stays authorized, and the retry
   * (authorizePaymentSession returns the existing payment of an authorized
   * session) would place the order with a canceled, uncapturable payment.
   * Every core caller catches this error and logs it (the authorize step's
   * compensation, cancel-order's and cancel-payment-collection's
   * cancelPaymentStep), so the failed checkout keeps a usable payment for the
   * retry, and cancelOrderWorkflow still cancels the order. A paid crypto order
   * is refunded by capturing the payment first and refunding the capture
   * (coins sent back by hand), never by canceling the payment.
   *
   * No payment row exists when the payment module calls this after its own
   * authorize write failed (no idempotency key, the write was rolled back):
   * that is a no-op, so the original error is the one reported.
   */
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    const data = (input.data ?? {}) as Partial<CryptoSessionData>
    const paymentId = input.context?.idempotency_key
    if (!paymentId || !(data.verification || data.tx)) {
      return { data: input.data }
    }
    this.logger_?.warn(
      `[crypto-payment] refused to cancel crypto payment ${paymentId} (session ${data.session_id ?? "?"}, ` +
        `${data.chain ?? "?"} transaction ${data.tx?.hash ?? "?"}): the coins were already received on-chain. ` +
        "A failed checkout keeps this payment usable for the retry. To cancel a paid crypto order, capture the " +
        "payment, then cancel the order (Medusa refunds the capture) and send the coins back by hand."
    )
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CRYPTO_CANCEL_REFUSED_MESSAGE)
  }

  // Receiving only: there are no private keys here, so refunds are sent by
  // hand from the store wallet. Medusa records the refund; the note flags it.
  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    return {
      data: {
        ...(input.data ?? {}),
        refund_note: "Crypto refunds are sent manually from the store wallet.",
      },
    }
  }

  async getWebhookActionAndData(
    _data: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    return { action: PaymentActions.NOT_SUPPORTED }
  }
}

export default CryptoPaymentProviderService
