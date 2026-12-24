import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

type Row = { held: string | number }

// GET /admin/loyalty/summary: what the programme owes (a customer liability) and what is in flight.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const pg = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION) as {
    raw: (sql: string) => Promise<{ rows: Array<Record<string, string | number>> }>
  }
  const [accounts, holds, pending] = await Promise.all([
    pg.raw(
      `SELECT COUNT(*) FILTER (WHERE store_credit_cents > 0)::int AS with_credit,
              COALESCE(SUM(store_credit_cents), 0)::int AS credit_cents,
              COALESCE(SUM(clawback_cents), 0)::int AS clawback_cents,
              COUNT(*) FILTER (WHERE clawback_cents > 0)::int AS in_clawback
       FROM loyalty_account WHERE deleted_at IS NULL`
    ),
    pg.raw(`SELECT COALESCE(SUM(amount_cents), 0)::int AS held FROM loyalty_hold WHERE status = 'active' AND deleted_at IS NULL`),
    pg.raw(`SELECT COALESCE(SUM(target_cents), 0)::int AS pending FROM loyalty_earning WHERE status = 'pending' AND deleted_at IS NULL`),
  ])
  const a = accounts.rows[0] ?? {}
  res.json({
    summary: {
      accounts_with_credit: Number(a.with_credit ?? 0),
      credit_cents: Number(a.credit_cents ?? 0),
      reserved_cents: Number((holds.rows[0] as unknown as Row | undefined)?.held ?? 0),
      pending_cents: Number(pending.rows[0]?.pending ?? 0),
      clawback_cents: Number(a.clawback_cents ?? 0),
      accounts_in_clawback: Number(a.in_clawback ?? 0),
    },
  })
}
