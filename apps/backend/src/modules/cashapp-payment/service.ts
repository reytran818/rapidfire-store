import { container as appContainer } from "@medusajs/framework"
import {
  AbstractPaymentProvider,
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
import { medusaAmountToCents } from "./lib/amount"
import { CashAppConfig, loadCashAppConfig } from "./lib/config"
import type { CashAppLedger, CashAppPaymentRecord } from "./lib/ledger-types"
import { generateUniqueReference, isValidReference } from "./lib/reference"
import {
  addHours,
  buildSessionData,
  CASHAPP_PROVIDER_IDENTIFIER,
  CashAppSessionData,
} from "./lib/session"
import { CASHAPP_LEDGER_MODULE } from "./ledger"

type Options = Record<string, unknown>

type SessionLookup = {
  retrievePaymentSession(
    id: string,
    config: { select: string[] }
  ): Promise<{ payment_collection_id?: string | null; amount?: unknown; currency_code?: string }>
}

type Dependencies = { logger?: Logger; cashAppLedger?: CashAppLedger }

/**
 * Manual, staff-verified Cash App payments.
 *
 * - initiatePayment: needs CASHAPP_CASHTAG; gives the session a unique short
 *   reference ("RF-7K2Q") the customer types into the Cash App note, the exact
 *   amount, a cash.app link and an expiry. Every server-owned key is written on
 *   each session write (null when unset), so client-sent values under those
 *   keys are overwritten; other client keys are never read.
 * - authorizePayment: returns AUTHORIZED so the order can be placed. This is NOT
 *   a payment confirmation: the order stays "Authorized" (awaiting payment)
 *   until staff capture it after seeing the money arrive in Cash App.
 * - capturePayment / cancelPayment: keep the cashAppLedger row in sync (best
 *   effort). Who captured, the Cash App transaction id and notes are written by
 *   the capture-cashapp-payment workflow, never into order metadata.
 */
class CashAppPaymentProviderService extends AbstractPaymentProvider<Options> {
  static identifier = CASHAPP_PROVIDER_IDENTIFIER

  protected config_: CashAppConfig
  protected logger_?: Logger
  protected container_: Dependencies

  constructor(container: Dependencies, options: Options) {
    super(container, options)
    this.container_ = container
    this.logger_ = container.logger
    this.config_ = loadCashAppConfig(process.env)
    for (const problem of this.config_.problems) {
      this.logger_?.warn(`[cashapp-payment] ${problem}`)
    }
  }

  // Providers only see the payment module's container; the ledger module is
  // taken from it when listed as a dependency, otherwise from the app container.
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

  protected ledger_(): CashAppLedger {
    const ledger = this.resolve_<CashAppLedger>(CASHAPP_LEDGER_MODULE)
    if (!ledger) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "Cash App payments are temporarily unavailable"
      )
    }
    return ledger
  }

  protected async session_(sessionId: string | undefined) {
    if (!sessionId) {
      return undefined
    }
    try {
      return await this.resolve_<SessionLookup>(Modules.PAYMENT)?.retrievePaymentSession(sessionId, {
        select: ["id", "payment_collection_id", "amount", "currency_code"],
      })
    } catch {
      return undefined
    }
  }

  protected requireCashtag_(): string {
    if (!this.config_.cashtag) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Cash App payments are not available on this store right now",
        "shopper_refusal"
      )
    }
    return this.config_.cashtag
  }

  protected amountCents_(amount: unknown, currencyCode: string): number {
    if (currencyCode.toLowerCase() !== "usd") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Cash App payments only support USD orders", "shopper_refusal")
    }
    let cents: number
    try {
      cents = medusaAmountToCents(amount as never)
    } catch {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid amount for a Cash App payment")
    }
    if (cents <= 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Cash App payments need an order total above $0",
        "shopper_refusal"
      )
    }
    return cents
  }

  protected toData_(row: CashAppPaymentRecord, sessionId: string): CashAppSessionData {
    return buildSessionData({
      sessionId,
      cashtag: row.cashtag,
      recipientName: this.config_.recipientName,
      amountCents: row.amount_cents,
      reference: row.reference,
      expiresAt: new Date(row.expires_at),
      placedAt: row.placed_at ? new Date(row.placed_at) : undefined,
    })
  }

  protected async findBySession_(
    ledger: CashAppLedger,
    sessionId: string | undefined,
    reference?: unknown
  ): Promise<CashAppPaymentRecord | undefined> {
    if (sessionId) {
      const [row] = await ledger.listCashAppPayments(
        { payment_session_id: sessionId },
        { take: 1, order: { created_at: "DESC" } }
      )
      if (row) {
        return row
      }
    }
    if (isValidReference(reference)) {
      const [row] = await ledger.listCashAppPayments({ reference }, { take: 1 })
      // A reference only counts for the session it was issued to.
      if (row && (!sessionId || row.payment_session_id === sessionId)) {
        return row
      }
    }
    return undefined
  }

  /** Creates or refreshes the ledger row for a session and returns it. */
  protected async upsertForSession_(args: {
    sessionId: string
    amountCents: number
    currencyCode: string
  }): Promise<CashAppPaymentRecord> {
    const cashtag = this.requireCashtag_()
    const ledger = this.ledger_()
    const expiresAt = addHours(new Date(), loadCashAppConfig(process.env).autoCancelHours)

    let row = await this.findBySession_(ledger, args.sessionId)
    if (!row) {
      // Re-selecting Cash App on the same cart keeps the same reference, so a
      // reference the customer already copied stays valid.
      const session = await this.session_(args.sessionId)
      const collectionId = session?.payment_collection_id ?? null
      if (collectionId) {
        ;[row] = await ledger.listCashAppPayments(
          { payment_collection_id: collectionId, status: "pending" },
          { take: 1, order: { created_at: "DESC" } }
        )
      }
      if (!row) {
        row = await this.createRow_(ledger, {
          payment_collection_id: collectionId,
          payment_session_id: args.sessionId,
          cashtag,
          amount_cents: args.amountCents,
          currency_code: args.currencyCode.toLowerCase(),
          status: "pending",
          expires_at: expiresAt,
        })
        return row
      }
    }

    if (row.status !== "pending") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "This Cash App payment can no longer be changed",
        "shopper_refusal"
      )
    }
    return ledger.updateCashAppPayments({
      id: row.id,
      payment_session_id: args.sessionId,
      cashtag,
      amount_cents: args.amountCents,
      currency_code: args.currencyCode.toLowerCase(),
      expires_at: expiresAt,
    })
  }

  protected async createRow_(
    ledger: CashAppLedger,
    data: Partial<CashAppPaymentRecord>
  ): Promise<CashAppPaymentRecord> {
    // The unique index on reference is the real guard; the lookup only avoids
    // most collisions. One retry covers a concurrent insert of the same code.
    for (let attempt = 0; attempt < 2; attempt++) {
      const reference = await generateUniqueReference(async (candidate) => {
        const taken = await ledger.listCashAppPayments({ reference: candidate }, { take: 1, select: ["id"] })
        return taken.length > 0
      })
      try {
        return await ledger.createCashAppPayments({ ...data, reference })
      } catch (error) {
        if (attempt === 1) {
          throw error
        }
      }
    }
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Could not create a Cash App payment")
  }

  protected async recordEvent_(
    ledger: CashAppLedger,
    row: CashAppPaymentRecord,
    action: string,
    details?: Record<string, unknown>
  ) {
    await ledger.createCashAppPaymentEvents({
      cashapp_payment_id: row.id,
      action,
      actor_type: "system",
      actor_id: null,
      details: details ?? null,
    })
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const sessionId =
      (typeof input.data?.session_id === "string" ? input.data.session_id : undefined) ??
      input.context?.idempotency_key
    if (!sessionId) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "A Cash App payment needs its session id")
    }
    this.requireCashtag_()
    const amountCents = this.amountCents_(input.amount, input.currency_code)
    const row = await this.upsertForSession_({
      sessionId,
      amountCents,
      currencyCode: input.currency_code,
    })
    return {
      id: `cashapp_${row.reference}`,
      data: this.toData_(row, sessionId) as unknown as Record<string, unknown>,
      status: PaymentSessionStatus.PENDING,
    }
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const previous = (input.data ?? {}) as Partial<CashAppSessionData>
    const sessionId =
      (typeof previous.session_id === "string" ? previous.session_id : undefined) ??
      input.context?.idempotency_key
    if (!sessionId) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "A Cash App payment needs its session id")
    }
    const amountCents = this.amountCents_(input.amount, input.currency_code)
    const row = await this.upsertForSession_({
      sessionId,
      amountCents,
      currencyCode: input.currency_code,
    })
    return {
      data: this.toData_(row, sessionId) as unknown as Record<string, unknown>,
      status: PaymentSessionStatus.PENDING,
    }
  }

  // Placing the order. Rebuilt from the ledger and the stored session amount,
  // never from client-supplied session data.
  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const data = (input.data ?? {}) as Partial<CashAppSessionData>
    const sessionId = input.context?.idempotency_key ?? data.session_id
    if (!this.config_.cashtag || !sessionId) {
      this.logger_?.warn(
        `[cashapp-payment] refused to place a Cash App order: ${!this.config_.cashtag ? "CASHAPP_CASHTAG is not set" : "missing session id"}`
      )
      return { data: input.data, status: PaymentSessionStatus.ERROR }
    }
    const ledger = this.ledger_()
    const row = await this.findBySession_(ledger, sessionId, data.reference)
    if (!row || row.status === "canceled" || row.status === "captured") {
      return { data: input.data, status: PaymentSessionStatus.ERROR }
    }

    const session = await this.session_(sessionId)
    let amountCents = row.amount_cents
    if (session?.amount !== undefined && session.amount !== null) {
      amountCents = this.amountCents_(session.amount, session.currency_code ?? row.currency_code)
    }

    const wasPlaced = row.status === "placed"
    const placedAt = row.placed_at ? new Date(row.placed_at) : new Date()
    const updated = await ledger.updateCashAppPayments({
      id: row.id,
      status: "placed",
      payment_session_id: sessionId,
      cashtag: this.config_.cashtag,
      amount_cents: amountCents,
      placed_at: placedAt,
      expires_at: addHours(placedAt, loadCashAppConfig(process.env).autoCancelHours),
    })
    if (!wasPlaced) {
      await this.recordEvent_(ledger, updated, "order_placed", { amount_cents: amountCents })
    }
    return {
      data: this.toData_(updated, sessionId) as unknown as Record<string, unknown>,
      status: PaymentSessionStatus.AUTHORIZED,
    }
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const data = (input.data ?? {}) as Partial<CashAppSessionData>
    return {
      data: input.data,
      status: data.placed_at ? PaymentSessionStatus.AUTHORIZED : PaymentSessionStatus.PENDING,
    }
  }

  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    return { data: input.data }
  }

  // Runs inside Medusa's capture from the guarded Mark paid workflow, which
  // records staff identity and the Cash App transaction id. The staff gate
  // refuses Cash App on the core admin capture route so cancellation and
  // capture always share the Cash App payment lock.
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    const data = (input.data ?? {}) as Partial<CashAppSessionData>
    await this.syncLedger_("captured", data, async (ledger, row) => {
      if (row.status === "captured") {
        return
      }
      const updated = await ledger.updateCashAppPayments({
        id: row.id,
        status: "captured",
        captured_at: new Date(),
        capture_id: input.context?.idempotency_key ?? null,
      })
      await this.recordEvent_(ledger, updated, "payment_captured", {
        capture_id: input.context?.idempotency_key ?? null,
      })
    })
    return { data: input.data }
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    const data = (input.data ?? {}) as Partial<CashAppSessionData>
    await this.syncLedger_("canceled", data, async (ledger, row) => {
      if (row.status === "captured" || row.status === "canceled") {
        return
      }
      const updated = await ledger.updateCashAppPayments({
        id: row.id,
        status: "canceled",
        canceled_at: new Date(),
      })
      await this.recordEvent_(ledger, updated, "payment_canceled")
    })
    return { data: input.data }
  }

  protected async syncLedger_(
    what: string,
    data: Partial<CashAppSessionData>,
    apply: (ledger: CashAppLedger, row: CashAppPaymentRecord) => Promise<void>
  ) {
    try {
      const ledger = this.ledger_()
      const row = await this.findBySession_(ledger, data.session_id, data.reference)
      if (row) {
        await apply(ledger, row)
      }
    } catch (error) {
      this.logger_?.error(
        `[cashapp-payment] could not record "${what}" for reference ${String(data.reference)}: ${(error as Error).message}`
      )
    }
  }

  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    return { data: input.data }
  }

  // Refunds are sent by hand from the store's Cash App account; Medusa records them.
  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    return { data: input.data }
  }

  async getWebhookActionAndData(
    _data: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    return { action: PaymentActions.NOT_SUPPORTED }
  }
}

export default CashAppPaymentProviderService
