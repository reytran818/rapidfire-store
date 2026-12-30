import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { LOYALTY_MODULE } from "../../../../../modules/loyalty"
import type LoyaltyModuleService from "../../../../../modules/loyalty/service"
import { pointsFromCents } from "../../../../../modules/loyalty/lib/math"
import { LEDGER_REASON_LABELS } from "../../../../../lib/loyalty/service"

const RECENT_ENTRY_LIMIT = 20

// GET /store/customers/me/loyalty
// store_credit_cents (integer cents) is the balance. points_balance is derived
// from it on every response (100 points = $1, so 1234 cents = 1234 points); the
// deprecated points_balance column is never read.
// Also: available_cents (spendable now: balance less credit reserved on carts, 0 while a clawback is owed),
// pending_cents (earned, inside the hold period), reserved_cents, clawback_cents, and the programme switch and rules
// the storefront needs to explain them. Balances show whether or not the programme is on.
// The built-in /store/customers/me* middleware already requires a customer
// session or bearer token; the actor id on the auth context is the customer.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    throw new MedusaError(
      MedusaError.Types.UNAUTHORIZED,
      "Customer authentication required"
    )
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const loyalty: LoyaltyModuleService = req.scope.resolve(LOYALTY_MODULE)
  const settings = await loyalty.getSettings()
  const program = {
    enabled: settings.program_enabled,
    min_order_cents: settings.min_redeem_order_cents,
    max_percent: settings.max_redeem_percent,
    hold_days: settings.hold_days,
    tiers: settings.program_enabled
      ? settings.earn_tiers.map((t) => ({
          from_cents: t.from_cents,
          rate_percent: Math.round(((t.rate_percent * settings.earn_multiplier_percent) / 100) * 1000) / 1000,
        }))
      : [],
  }

  const {
    data: [customer],
  } = await query.graph({
    entity: "customer",
    fields: [
      "id",
      "loyalty_account.id",
      "loyalty_account.store_credit_cents",
      "loyalty_account.tier",
    ],
    filters: { id: customerId },
  })

  const account = customer?.loyalty_account
  if (!account) {
    res.json({
      points_balance: 0,
      store_credit_cents: 0,
      available_cents: 0,
      pending_cents: 0,
      reserved_cents: 0,
      clawback_cents: 0,
      tier: null,
      program,
      recent_entries: [],
      pending_entries: [],
    })
    return
  }

  const [entries, summary, pending] = await Promise.all([
    loyalty.listLoyaltyLedgerEntries(
      { account_id: account.id },
      { take: RECENT_ENTRY_LIMIT, order: { created_at: "DESC" } }
    ),
    loyalty.summarize(account.id),
    loyalty.listLoyaltyEarnings(
      { account_id: account.id, status: "pending" },
      { take: 20, order: { created_at: "DESC" } }
    ),
  ])

  res.json({
    points_balance: pointsFromCents(summary.store_credit_cents),
    store_credit_cents: summary.store_credit_cents,
    available_cents: summary.available_cents,
    pending_cents: summary.pending_cents,
    reserved_cents: summary.reserved_cents,
    clawback_cents: summary.clawback_cents,
    tier: account.tier ?? null,
    program,
    // An allow-list: ledger metadata and staff reasons are never sent.
    recent_entries: entries.map((entry) => {
      const meta = (entry.metadata ?? {}) as { order_display_id?: string | null }
      return {
        id: entry.id,
        delta_points: pointsFromCents(entry.delta_credit_cents),
        delta_credit_cents: entry.delta_credit_cents,
        reason: entry.reason,
        label: LEDGER_REASON_LABELS[entry.reason] ?? "Rewards activity",
        order_display_id: meta.order_display_id ?? null,
        created_at: entry.created_at,
      }
    }),
    pending_entries: pending
      .filter((p) => p.target_cents > 0)
      .map((p) => ({
        id: p.id,
        amount_cents: p.target_cents,
        order_display_id: p.order_display_id,
        release_at: p.release_at,
      })),
  })
}
