import type { Adjust, Database } from "./lib/friends"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils"
import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import LoyaltyAccount from "./models/loyalty-account"
import LoyaltyLedgerEntry from "./models/loyalty-ledger-entry"
import LoyaltyEarning from "./models/loyalty-earning"
import LoyaltyHold from "./models/loyalty-hold"
import LoyaltySetting from "./models/loyalty-setting"
import { resolveDeltas } from "./lib/math"
import { planRepay, planTakeBack } from "./lib/redeem"
import { DEFAULT_LOYALTY_SETTINGS, normaliseTiers, resolveSettings, type LoyaltySettings } from "./lib/settings"

// Parameters: credit delta, credit delta, account id, allow_negative, credit delta.
// In an UPDATE every right-hand side sees the row as it was before the
// statement, so both columns derive from the same prior balance.
const ADJUST_SQL = `
UPDATE loyalty_account
SET store_credit_cents = store_credit_cents + ?::int,
    points_balance = ROUND((store_credit_cents + ?::int) / 100.0)::int,
    updated_at = now()
WHERE id = ? AND deleted_at IS NULL
  AND (?::boolean OR store_credit_cents + ?::int >= 0)
RETURNING id, customer_id, points_balance, store_credit_cents, clawback_cents, tier, legacy_user_id, metadata
`

// Same, for movements that also change the clawback. The caller holds the row (SELECT ... FOR UPDATE) and has
// planned the split, so neither guard can fail; they are kept as a second line of defence.
const ADJUST_CLAWBACK_SQL = `
UPDATE loyalty_account
SET store_credit_cents = store_credit_cents + ?::int,
    clawback_cents = clawback_cents + ?::int,
    points_balance = ROUND((store_credit_cents + ?::int) / 100.0)::int,
    updated_at = now()
WHERE id = ? AND deleted_at IS NULL
  AND store_credit_cents + ?::int >= 0
  AND clawback_cents + ?::int >= 0
RETURNING id, customer_id, points_balance, store_credit_cents, clawback_cents, tier, legacy_user_id, metadata
`

const LOCK_ACCOUNT_SQL = `
SELECT id, customer_id, store_credit_cents, clawback_cents FROM loyalty_account
WHERE id = ? AND deleted_at IS NULL FOR UPDATE
`

// Serialises everything that spends or reserves one account's credit across processes.
const ADVISORY_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended(?, 0))`

const ACTIVE_HOLDS_SQL = `
SELECT COALESCE(SUM(amount_cents), 0)::int AS held
FROM loyalty_hold
WHERE account_id = ? AND status = 'active' AND deleted_at IS NULL AND cart_id <> ?
`

const ALL_ACTIVE_HOLDS_SQL = `
SELECT COALESCE(SUM(amount_cents), 0)::int AS held
FROM loyalty_hold
WHERE account_id = ? AND status = 'active' AND deleted_at IS NULL
`

const PENDING_SQL = `
SELECT COALESCE(SUM(target_cents), 0)::int AS pending
FROM loyalty_earning
WHERE account_id = ? AND status = 'pending' AND deleted_at IS NULL
`

const SYNC_MIRROR_SQL = `
UPDATE loyalty_account
SET points_balance = ROUND(store_credit_cents / 100.0)::int, updated_at = now()
WHERE deleted_at IS NULL AND points_balance <> ROUND(store_credit_cents / 100.0)::int
RETURNING id
`

const LEDGER_DRIFT_SQL = `
SELECT a.id, a.store_credit_cents, COALESCE(SUM(e.delta_credit_cents), 0) AS ledger_cents
FROM loyalty_account a
LEFT JOIN loyalty_ledger_entry e ON e.account_id = a.id AND e.deleted_at IS NULL
WHERE a.deleted_at IS NULL
GROUP BY a.id, a.store_credit_cents
HAVING a.store_credit_cents <> COALESCE(SUM(e.delta_credit_cents), 0)
`

export type LoyaltyAccountRecord = {
  id: string
  customer_id: string
  points_balance: number
  store_credit_cents: number
  clawback_cents?: number
  tier: string | null
  legacy_user_id: string | null
  metadata: Record<string, unknown> | null
}

export type LoyaltyLedgerRecord = {
  id: string
  account_id: string
  delta_points: number
  delta_credit_cents: number
  delta_clawback_cents?: number
  idempotency_key?: string | null
  reason: string
  legacy_ref: string | null
  metadata: Record<string, unknown> | null
  created_at: Date | string
}

export type GetOrCreateLoyaltyAccountInput = {
  customer_id: string
  legacy_user_id?: string | null
  tier?: string | null
  metadata?: Record<string, unknown> | null
}

export type AdjustLoyaltyAccountInput = {
  account_id: string
  // store_credit_cents is canonical. delta_points (1 point = $1) is accepted
  // for convenience and converted to cents; give one or two consistent values.
  delta_points?: number
  delta_credit_cents?: number
  reason: string
  legacy_ref?: string | null
  metadata?: Record<string, unknown> | null
  // Balances may not go below zero unless explicitly allowed (admin fixes).
  allow_negative?: boolean
  /** Admin deductions may use only credit not reserved by carts, checked under the account lock. */
  protect_reservations?: boolean
  // Stable key of the event behind this movement. A second call with the same key writes nothing and returns
  // the first entry (`duplicate: true`), so retried events never double-book.
  idempotency_key?: string | null
  // How a movement treats the account's clawback (money owed back after spent credit was reversed):
  //  "repay"     delta_credit_cents >= 0: the clawback is repaid first, only the rest reaches the balance
  //  "take_back" delta_credit_cents <= 0: the balance gives what it has, the shortfall becomes clawback
  //  "restore"   a cancelled order gives back what it redeemed: delta_credit_cents is what was debited and
  //              restore_shortfall_cents the clawback that debit caused; what is still owed is cleared, what later
  //              earnings already repaid is returned to the balance
  clawback_mode?: "repay" | "take_back" | "restore"
  restore_shortfall_cents?: number
}

export type AdjustResult = {
  account: LoyaltyAccountRecord
  entry: LoyaltyLedgerRecord
  duplicate: boolean
}

export type LoyaltyHoldRecord = {
  id: string
  account_id: string
  customer_id: string
  cart_id: string
  amount_cents: number
  status: "active" | "consumed" | "released"
  order_id: string | null
  credit_line_id: string | null
}

export type ReserveHoldInput = {
  account_id: string
  customer_id: string
  cart_id: string
  amount_cents: number
  /** Reuse the recorded hold when a completion renews or revives it. */
  hold_id?: string | null
  /** Money moved already: preserve identical recorded terms even if the usable balance has changed. */
  preserve_terms?: boolean
}

export type BalanceSummary = {
  store_credit_cents: number
  clawback_cents: number
  /** Credit set aside for carts that have not been placed yet. */
  reserved_cents: number
  /** Earned but still inside the hold period. */
  pending_cents: number
  /** What can be applied to a cart right now. */
  available_cents: number
}

function isUniqueViolation(error: unknown): boolean {
  // Medusa's DB error mapper turns a 23505 into a DUPLICATE_ERROR ("... already exists").
  const e = error as { code?: string; type?: string; message?: string; cause?: { code?: string } } | null
  return (
    e?.code === "23505" ||
    e?.cause?.code === "23505" ||
    e?.type === "duplicate_error" ||
    /duplicate key value|unique constraint|already exists/i.test(e?.message ?? "")
  )
}

async function findEntryByKey(
  service: LoyaltyModuleService,
  key: string,
  sharedContext: Context<SqlEntityManager>
): Promise<{ account: LoyaltyAccountRecord; entry: LoyaltyLedgerRecord } | null> {
  const [entry] = await service.listLoyaltyLedgerEntries({ idempotency_key: key }, { take: 1 }, sharedContext)
  if (!entry) {
    return null
  }
  const account = await service.retrieveLoyaltyAccount(
    (entry as unknown as { account_id: string }).account_id,
    {},
    sharedContext
  )
  return { account: account as LoyaltyAccountRecord, entry: entry as unknown as LoyaltyLedgerRecord }
}

class LoyaltyModuleService extends MedusaService({
  LoyaltyAccount,
  LoyaltyLedgerEntry,
  LoyaltySetting,
  LoyaltyEarning,
  LoyaltyHold,
}) {
  @InjectManager()
  async friendTransaction<T>(
    work: (db: Database, adjust: Adjust) => Promise<T>,
    @MedusaContext() context: Context<SqlEntityManager> = {}
  ): Promise<T> {
    return this.friendTransaction_(work, context)
  }

  @InjectTransactionManager()
  protected async friendTransaction_<T>(
    work: (db: Database, adjust: Adjust) => Promise<T>,
    @MedusaContext() context: Context<SqlEntityManager> = {}
  ): Promise<T> {
    return work(context.transactionManager as Database, input => this.adjust_(input, context))
  }

  /**
   * Returns the customer's loyalty account, creating an empty one when none
   * exists. Never changes the balance of an existing account.
   */
  @InjectManager()
  async getOrCreate(
    input: GetOrCreateLoyaltyAccountInput,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<{ account: LoyaltyAccountRecord; created: boolean }> {
    const [existing] = await this.listLoyaltyAccounts(
      { customer_id: input.customer_id },
      { take: 1 },
      sharedContext
    )
    if (existing) {
      return { account: existing as LoyaltyAccountRecord, created: false }
    }

    try {
      const account = await this.createLoyaltyAccounts(
        {
          customer_id: input.customer_id,
          legacy_user_id: input.legacy_user_id ?? null,
          tier: input.tier ?? null,
          metadata: input.metadata ?? null,
          points_balance: 0,
          store_credit_cents: 0,
        },
        sharedContext
      )
      return { account: account as LoyaltyAccountRecord, created: true }
    } catch (error) {
      // A concurrent caller created the account first (unique customer_id).
      const [raced] = await this.listLoyaltyAccounts(
        { customer_id: input.customer_id },
        { take: 1 },
        sharedContext
      )
      if (raced) {
        return { account: raced as LoyaltyAccountRecord, created: false }
      }
      throw error
    }
  }

  /**
   * Applies a delta to an account and appends the matching ledger entry in one
   * transaction. The balance changes with a single
   * `UPDATE ... SET balance = balance + delta ... WHERE balance + delta >= 0`,
   * so concurrent adjustments serialise on the row lock and can neither lose
   * an update nor overdraw the account. The ledger insert shares the same
   * transaction: both happen or neither does.
   *
   * store_credit_cents is canonical; the deprecated integer points_balance
   * column is recomputed from it inside the same statement.
   */
  @InjectManager()
  async adjust(
    input: AdjustLoyaltyAccountInput,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<AdjustResult> {
    try {
      return await this.adjust_(input, sharedContext)
    } catch (error) {
      // Two callers with the same idempotency key raced: the unique index let one through and rolled the other back.
      if (input.idempotency_key && isUniqueViolation(error)) {
        const existing = await findEntryByKey(this, input.idempotency_key, sharedContext)
        if (existing) {
          return { ...existing, duplicate: true }
        }
      }
      throw error
    }
  }

  @InjectTransactionManager()
  protected async adjust_(
    input: AdjustLoyaltyAccountInput,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<AdjustResult> {
    const { credit: requestedCredit } = resolveDeltas(input)
    const manager = sharedContext.transactionManager as SqlEntityManager

    let protectedAccount: { store_credit_cents: number } | undefined
    if (input.protect_reservations || input.idempotency_key) {
      await manager.execute(ADVISORY_LOCK_SQL, [input.account_id])
      ;[protectedAccount] = await manager.execute(LOCK_ACCOUNT_SQL, [input.account_id])
      if (!protectedAccount) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Loyalty account was not found")
    }
    if (input.idempotency_key) {
      const existing = await findEntryByKey(this, input.idempotency_key, sharedContext)
      if (existing) {
        return { ...existing, duplicate: true }
      }
    }

    if (input.protect_reservations && protectedAccount && requestedCredit < 0) {
      const [held] = await manager.execute(ALL_ACTIVE_HOLDS_SQL, [input.account_id])
      const room = Math.max(0, Number(protectedAccount.store_credit_cents) - Number(held?.held ?? 0))
      if (-requestedCredit > room) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `Only ${(room / 100).toFixed(2)} can be taken away: the rest is reserved on a bag or not there`)
      }
    }

    let credit = requestedCredit
    let clawbackDelta = 0
    let rows: LoyaltyAccountRecord[]

    if (input.clawback_mode) {
      // Plan the split under a row lock, then apply it in one UPDATE.
      const [locked] = (await manager.execute(LOCK_ACCOUNT_SQL, [input.account_id])) as Array<{
        store_credit_cents: number
        clawback_cents: number
      }>
      if (!locked) {
        throw new MedusaError(MedusaError.Types.NOT_FOUND, `Loyalty account ${input.account_id} was not found`)
      }
      if (input.clawback_mode === "repay") {
        if (requestedCredit < 0) {
          throw new MedusaError(MedusaError.Types.INVALID_DATA, "A repaying movement cannot be negative")
        }
        const plan = planRepay(Number(locked.clawback_cents), requestedCredit)
        credit = plan.toBalanceCents
        clawbackDelta = plan.repayCents ? -plan.repayCents : 0
      } else if (input.clawback_mode === "restore") {
        const shortfall = Math.max(0, Math.round(input.restore_shortfall_cents ?? 0))
        const cleared = Math.min(shortfall, Number(locked.clawback_cents))
        credit = requestedCredit + (shortfall - cleared)
        clawbackDelta = cleared ? -cleared : 0
      } else if (input.clawback_mode === "take_back") {
        if (requestedCredit > 0) {
          throw new MedusaError(MedusaError.Types.INVALID_DATA, "A take-back cannot be positive")
        }
        const plan = planTakeBack(Number(locked.store_credit_cents), -requestedCredit)
        credit = plan.debitCents ? -plan.debitCents : 0
        clawbackDelta = plan.clawbackCents
      }
      rows = (await manager.execute(ADJUST_CLAWBACK_SQL, [
        credit,
        clawbackDelta,
        credit,
        input.account_id,
        credit,
        clawbackDelta,
      ])) as LoyaltyAccountRecord[]
    } else {
      rows = (await manager.execute(ADJUST_SQL, [
        credit,
        credit,
        input.account_id,
        !!input.allow_negative,
        credit,
      ])) as LoyaltyAccountRecord[]
    }

    if (!rows.length) {
      const [exists] = await this.listLoyaltyAccounts({ id: input.account_id }, { take: 1 }, sharedContext)
      throw exists
        ? new MedusaError(MedusaError.Types.NOT_ALLOWED, "Loyalty balance cannot go below zero")
        : new MedusaError(MedusaError.Types.NOT_FOUND, `Loyalty account ${input.account_id} was not found`)
    }

    const entry = await this.createLoyaltyLedgerEntries(
      {
        account_id: input.account_id,
        delta_points: resolveDeltas({ delta_credit_cents: credit }).pointsMirror,
        delta_credit_cents: credit,
        delta_clawback_cents: clawbackDelta,
        idempotency_key: input.idempotency_key ?? null,
        reason: input.reason,
        legacy_ref: input.legacy_ref ?? null,
        metadata: input.metadata ?? null,
      },
      sharedContext
    )

    return {
      account: rows[0],
      entry: entry as unknown as LoyaltyLedgerRecord,
      duplicate: false,
    }
  }

  // ----- settings -------------------------------------------------------------------------------------------

  /** The programme settings; defaults (programme OFF) when staff never saved any. */
  async getSettings(): Promise<LoyaltySettings> {
    const [row] = await this.listLoyaltySettings({ key: "default" }, { take: 1 })
    return resolveSettings(row as never)
  }

  /**
   * Creates or updates the single settings row. Switching the programme on (from off) stamps
   * `program_enabled_since`: only orders paid after it earn, so nothing is credited retroactively.
   */
  async saveSettings(patch: Partial<Omit<LoyaltySettings, "key" | "program_enabled_since">>, now = new Date()): Promise<LoyaltySettings> {
    const [row] = await this.listLoyaltySettings({ key: "default" }, { take: 1 })
    const current = resolveSettings(row as never)
    const next = resolveSettings({ ...current, ...patch })
    const turningOn = next.program_enabled && !current.program_enabled
    const data = {
      program_enabled: next.program_enabled,
      program_enabled_since: turningOn ? now : current.program_enabled_since ? new Date(current.program_enabled_since) : null,
      earn_tiers: (normaliseTiers(next.earn_tiers) ?? DEFAULT_LOYALTY_SETTINGS.earn_tiers) as unknown as Record<string, unknown>,
      earn_multiplier_percent: next.earn_multiplier_percent,
      hold_days: next.hold_days,
      min_redeem_order_cents: next.min_redeem_order_cents,
      max_redeem_percent: next.max_redeem_percent,
      min_cash_due_cents: next.min_cash_due_cents,
    }
    if (row) {
      await this.updateLoyaltySettings({ key: "default", ...data } as never)
    } else {
      await this.createLoyaltySettings({ key: "default", ...data } as never)
    }
    return this.getSettings()
  }

  // ----- balance, holds ---------------------------------------------------------------------------------------

  /** Balance, clawback, reserved (active holds), pending (inside the hold period) and what can be applied now. */
  @InjectManager()
  async summarize(
    accountId: string,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<BalanceSummary> {
    const manager = sharedContext.manager as SqlEntityManager
    const [account] = await this.listLoyaltyAccounts({ id: accountId }, { take: 1 }, sharedContext)
    const [held] = (await manager.execute(ALL_ACTIVE_HOLDS_SQL, [accountId])) as Array<{ held: number }>
    const [pending] = (await manager.execute(PENDING_SQL, [accountId])) as Array<{ pending: number }>
    const balance = Number((account as { store_credit_cents?: number } | undefined)?.store_credit_cents ?? 0)
    const clawback = Number((account as { clawback_cents?: number } | undefined)?.clawback_cents ?? 0)
    const reserved = Number(held?.held ?? 0)
    return {
      store_credit_cents: balance,
      clawback_cents: clawback,
      reserved_cents: reserved,
      pending_cents: Number(pending?.pending ?? 0),
      available_cents: clawback > 0 ? 0 : Math.max(0, balance - reserved),
    }
  }

  /**
   * Credit the cart may use: the balance less holds on OTHER carts (the cart's own hold does not count against it).
   */
  @InjectManager()
  async availableForCart(
    accountId: string,
    cartId: string,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<{ available_cents: number; clawback_cents: number; balance_cents: number }> {
    const manager = sharedContext.manager as SqlEntityManager
    const [account] = await this.listLoyaltyAccounts({ id: accountId }, { take: 1 }, sharedContext)
    const [held] = (await manager.execute(ACTIVE_HOLDS_SQL, [accountId, cartId])) as Array<{ held: number }>
    const balance = Number((account as { store_credit_cents?: number } | undefined)?.store_credit_cents ?? 0)
    const clawback = Number((account as { clawback_cents?: number } | undefined)?.clawback_cents ?? 0)
    return {
      available_cents: Math.max(0, balance - Number(held?.held ?? 0)),
      clawback_cents: clawback,
      balance_cents: balance,
    }
  }

  /**
   * Sets aside `amount_cents` for a cart, replacing the cart's own earlier hold. Atomic across processes: it takes the
   * account's advisory lock, then refuses unless balance - other holds >= amount and no clawback is owed. Two
   * checkouts can therefore never reserve the same credit.
   */
  @InjectManager()
  async reserveHold(
    input: ReserveHoldInput,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<LoyaltyHoldRecord> {
    return await this.reserveHold_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async reserveHold_(
    input: ReserveHoldInput,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<LoyaltyHoldRecord> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    const amount = Math.round(input.amount_cents)
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Store credit amount must be positive", "shopper_refusal")
    }
    await manager.execute(ADVISORY_LOCK_SQL, [input.account_id])
    const [locked] = (await manager.execute(LOCK_ACCOUNT_SQL, [input.account_id])) as Array<{
      customer_id: string
      store_credit_cents: number
      clawback_cents: number
    }>
    if (!locked) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Loyalty account was not found")
    if (locked.customer_id !== input.customer_id) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Store credit account ownership changed")
    const [existing] = await this.listLoyaltyHolds(
      input.hold_id ? { id: input.hold_id, status: ["active", "released"] } : { cart_id: input.cart_id, status: "active" },
      { take: 1 }, sharedContext
    )
    if (existing && (existing.account_id !== input.account_id || existing.customer_id !== input.customer_id || existing.cart_id !== input.cart_id)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Store credit reservation ownership changed")
    }
    if (input.preserve_terms && (!existing || existing.amount_cents !== amount || existing.id !== input.hold_id)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Recorded store credit reservation changed")
    }
    if (!input.preserve_terms) {
      if (Number(locked.clawback_cents) > 0) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Store credit is unavailable until a refund adjustment is repaid", "shopper_refusal")
      }
      const [others] = (await manager.execute(ACTIVE_HOLDS_SQL, [input.account_id, input.cart_id])) as Array<{ held: number }>
      if (Number(locked.store_credit_cents) - Number(others?.held ?? 0) < amount) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Not enough store credit available", "shopper_refusal")
      }
    }
    if (existing) {
      // Explicitly renew even an unchanged amount. A stale expiry snapshot must not release this reservation.
      const [updated] = await manager.execute(
        "UPDATE loyalty_hold SET amount_cents = ?, status = 'active', updated_at = clock_timestamp() WHERE id = ? AND deleted_at IS NULL RETURNING *",
        [amount, existing.id]
      )
      return updated as LoyaltyHoldRecord
    }
    const created = await this.createLoyaltyHolds(
      {
        account_id: input.account_id,
        customer_id: input.customer_id,
        cart_id: input.cart_id,
        amount_cents: amount,
        status: "active",
      },
      sharedContext
    )
    return created as unknown as LoyaltyHoldRecord
  }

  /** Releases the cart's active hold (credit removed from the cart, or the cart was abandoned). Idempotent. */
  @InjectManager()
  async releaseHold(
    cartId: string,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<boolean> {
    return await this.releaseHold_(cartId, sharedContext)
  }

  @InjectTransactionManager()
  protected async releaseHold_(cartId: string, @MedusaContext() sharedContext: Context<SqlEntityManager> = {}): Promise<boolean> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    const holds = await this.listLoyaltyHolds({ cart_id: cartId, status: "active" }, { take: 5 }, sharedContext)
    let changed = false
    for (const hold of holds) {
      await manager.execute(ADVISORY_LOCK_SQL, [hold.account_id])
      await manager.execute(LOCK_ACCOUNT_SQL, [hold.account_id])
      const rows = await manager.execute("UPDATE loyalty_hold SET status = 'released', updated_at = clock_timestamp() WHERE id = ? AND status = 'active' AND deleted_at IS NULL RETURNING id", [hold.id])
      changed ||= rows.length > 0
    }
    return changed
  }

  /** Expire only the unchanged, still-expired snapshot, after rechecking cart/payment state inside the account lock. */
  @InjectManager()
  async expireHold(
    input: { id: string; account_id: string; updated_at: Date | string; cutoff: Date },
    canExpire: () => Promise<boolean>,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<boolean> {
    return await this.expireHold_(input, canExpire, sharedContext)
  }

  @InjectTransactionManager()
  protected async expireHold_(
    input: { id: string; account_id: string; updated_at: Date | string; cutoff: Date },
    canExpire: () => Promise<boolean>,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<boolean> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    await manager.execute(ADVISORY_LOCK_SQL, [input.account_id])
    await manager.execute(LOCK_ACCOUNT_SQL, [input.account_id])
    const params = [input.id, input.account_id, new Date(input.updated_at), input.cutoff]
    const condition = "id = ? AND account_id = ? AND status = 'active' AND deleted_at IS NULL AND date_trunc('milliseconds', updated_at) = ?::timestamptz AND updated_at < ?::timestamptz"
    const eligible = await manager.execute(`SELECT id FROM loyalty_hold WHERE ${condition} FOR UPDATE`, params)
    if (!eligible.length || !(await canExpire())) return false
    const rows = await manager.execute(`UPDATE loyalty_hold SET status = 'released', updated_at = clock_timestamp() WHERE ${condition} RETURNING id`, params)
    return rows.length > 0
  }

  /** Records the credit line created for the hold (so the order's credit line can be traced to it). */
  async attachCreditLine(holdId: string, creditLineId: string): Promise<void> {
    await this.updateLoyaltyHolds({ id: holdId, credit_line_id: creditLineId })
  }

  /**
   * The order was placed with `amount_cents` of store credit on it: turns the cart's hold into a ledger debit,
   * under the account lock. Idempotent through the ledger key `redeem:<order>`. If an admin lowered the balance
   * after the hold, the balance still never goes below zero: the shortfall becomes a clawback that blocks
   * further redemption.
   */
  @InjectManager()
  async consumeHold(
    input: { account_id: string; cart_id: string | null; order_id: string; amount_cents: number; order_display_id?: string | null },
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<{ debited_cents: number; shortfall_cents: number; duplicate: boolean }> {
    return await this.consumeHold_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async consumeHold_(
    input: { account_id: string; cart_id: string | null; order_id: string; amount_cents: number; order_display_id?: string | null },
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<{ debited_cents: number; shortfall_cents: number; duplicate: boolean }> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    await manager.execute(ADVISORY_LOCK_SQL, [input.account_id])
    const key = `redeem:${input.order_id}`
    const amount = Math.max(0, Math.round(input.amount_cents))
    const result = await this.adjust_(
      {
        account_id: input.account_id,
        delta_credit_cents: -amount,
        clawback_mode: "take_back",
        idempotency_key: key,
        reason: "redeemed",
        metadata: {
          order_id: input.order_id,
          order_display_id: input.order_display_id ?? null,
          cart_id: input.cart_id,
          amount_cents: amount,
        },
      },
      sharedContext
    )
    if (input.cart_id) {
      const holds = await this.listLoyaltyHolds({ cart_id: input.cart_id, status: ["active", "released"] }, { take: 5 }, sharedContext)
      for (const hold of holds) {
        await this.updateLoyaltyHolds({ id: hold.id, status: "consumed", order_id: input.order_id }, sharedContext)
      }
    }
    return {
      debited_cents: Math.abs(result.entry.delta_credit_cents),
      shortfall_cents: Number(result.entry.delta_clawback_cents ?? 0),
      duplicate: result.duplicate,
    }
  }

  /**
   * A cancelled order gets its redeemed credit back (what was actually debited, and the clawback it caused is
   * cleared). Idempotent through `restore:<order>`. Returns null when the order redeemed nothing.
   */
  @InjectManager()
  async restoreRedemption(
    orderId: string,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<{ restored_cents: number; duplicate: boolean } | null> {
    return await this.restoreRedemption_(orderId, sharedContext)
  }

  @InjectTransactionManager()
  protected async restoreRedemption_(
    orderId: string,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<{ restored_cents: number; duplicate: boolean } | null> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    const [redeem] = await this.listLoyaltyLedgerEntries({ idempotency_key: `redeem:${orderId}` }, { take: 1 }, sharedContext)
    if (!redeem) {
      return null
    }
    const accountId = (redeem as unknown as { account_id: string }).account_id
    await manager.execute(ADVISORY_LOCK_SQL, [accountId])
    const debited = Math.abs(redeem.delta_credit_cents)
    const shortfall = Number((redeem as unknown as { delta_clawback_cents?: number }).delta_clawback_cents ?? 0)
    const result = await this.adjust_(
      {
        account_id: accountId,
        delta_credit_cents: debited,
        clawback_mode: "restore",
        restore_shortfall_cents: shortfall,
        idempotency_key: `restore:${orderId}`,
        reason: "redeem_restored",
        metadata: { order_id: orderId },
      },
      sharedContext
    )
    return { restored_cents: result.entry.delta_credit_cents, duplicate: result.duplicate }
  }

  /** Ledger movement and earning progress commit together. Also recovers ledger steps written by the old split transaction. */
  @InjectManager()
  async settleEarning(
    input: { earning_id: string; target_cents: number; released: boolean; reversed: boolean },
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<{ changed: boolean; status: "pending" | "available" | "reversed" }> {
    return await this.settleEarning_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async settleEarning_(
    input: { earning_id: string; target_cents: number; released: boolean; reversed: boolean },
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<{ changed: boolean; status: "pending" | "available" | "reversed" }> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    const initial = await this.retrieveLoyaltyEarning(input.earning_id, {}, sharedContext)
    await manager.execute(ADVISORY_LOCK_SQL, [initial.account_id])
    await manager.execute(LOCK_ACCOUNT_SQL, [initial.account_id])
    const [row] = await manager.execute("SELECT * FROM loyalty_earning WHERE id = ? AND deleted_at IS NULL FOR UPDATE", [input.earning_id])
    if (!row) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Earning was not found")
    const prefix = `earn:${row.order_id}:`
    const entries = (await this.listLoyaltyLedgerEntries({ account_id: row.account_id, idempotency_key: { $like: `${prefix}%` } }, { take: null }, sharedContext)).filter((entry) => entry.idempotency_key?.startsWith(prefix))
    let applied = entries.reduce((sum, entry) => sum + entry.delta_credit_cents - Number(entry.delta_clawback_cents ?? 0), 0)
    let seq = entries.reduce((max, entry) => Math.max(max, Number(entry.idempotency_key?.split(":").pop() ?? 0)), 0)
    const delta = input.released || (applied > input.target_cents) ? input.target_cents - applied : 0
    if (delta) {
      const result = await this.adjust_({
        account_id: row.account_id,
        delta_credit_cents: delta,
        clawback_mode: delta > 0 ? "repay" : "take_back",
        idempotency_key: `earn:${row.order_id}:${seq + 1}`,
        reason: delta > 0 ? "earned" : "earn_reversed",
        metadata: { order_id: row.order_id, order_display_id: row.order_display_id, earned_cents: row.earned_cents, target_cents: input.target_cents, step: seq + 1, amount_cents: delta },
      }, sharedContext)
      applied += result.entry.delta_credit_cents - Number(result.entry.delta_clawback_cents ?? 0)
      seq += 1
    }
    const status = input.reversed ? "reversed" : applied > 0 || input.released ? "available" : "pending"
    const changed = applied !== Number(row.applied_cents) || seq !== Number(row.seq) || status !== row.status || input.target_cents !== Number(row.target_cents)
    if (changed) await this.updateLoyaltyEarnings({ id: row.id, applied_cents: applied, seq, status, target_cents: input.target_cents }, sharedContext)
    return { changed, status }
  }

  /**
   * Repair: set the deprecated points_balance mirror to ROUND(credit / 100)
   * wherever it differs. Idempotent; returns the ids it changed.
   */
  @InjectManager()
  async syncPointsMirror(
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<string[]> {
    return await this.syncPointsMirror_(sharedContext)
  }

  @InjectTransactionManager()
  protected async syncPointsMirror_(
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<string[]> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    const rows = (await manager.execute(SYNC_MIRROR_SQL, [])) as Array<{ id: string }>
    return rows.map((row) => row.id)
  }

  /**
   * Accounts whose store_credit_cents differs from the sum of their ledger
   * entries. Read-only diagnostic: the ledger is history, never rewritten.
   */
  @InjectManager()
  async findLedgerDrift(
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<Array<{ id: string; store_credit_cents: number; ledger_cents: number }>> {
    const manager = sharedContext.manager as SqlEntityManager
    const rows = (await manager.execute(LEDGER_DRIFT_SQL, [])) as Array<{
      id: string
      store_credit_cents: number | string
      ledger_cents: number | string
    }>
    return rows.map((row) => ({
      id: row.id,
      store_credit_cents: Number(row.store_credit_cents),
      ledger_cents: Number(row.ledger_cents),
    }))
  }
}

export default LoyaltyModuleService
