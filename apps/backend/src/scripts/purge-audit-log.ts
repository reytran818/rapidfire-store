import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"

// Optional retention for the staff activity log. DEFAULT IS KEEP FOREVER: nothing runs this on a schedule.
//
//   npx medusa exec ./src/scripts/purge-audit-log.ts -- --older-than-days=730           dry run: counts only
//   npx medusa exec ./src/scripts/purge-audit-log.ts -- --older-than-days=730 --confirm  deletes
//
// The activity log refuses UPDATE and DELETE in the database. This script is the only thing allowed to delete: it
// sets `rapidfire.audit_purge = 'on'` for its own transaction (see the staff module's second migration), deletes
// entries older than the cutoff, and writes one row recording what it removed. `pg_dump -Fc rapidfire_medusa`
// first. The owner decides the period (docs/owner-decisions.md).
export default async function purgeAuditLog({ container, args }: ExecArgs) {
  const argv = [...(args ?? []), ...process.argv.slice(2)]
  // --older-than-days=N, else STAFF_AUDIT_RETENTION_DAYS (unset = keep forever: the script then refuses to run)
  const days = Number(argv.find((a) => a.startsWith("--older-than-days="))?.split("=")[1] ?? process.env.STAFF_AUDIT_RETENTION_DAYS)
  const confirm = argv.includes("--confirm")
  if (!Number.isFinite(days) || days < 30) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Pass --older-than-days=<N> (at least 30) or set STAFF_AUDIT_RETENTION_DAYS; unset means keep forever")
  }
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as {
    raw: (sql: string, bindings?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
    transaction: <T>(fn: (trx: { raw: (sql: string, bindings?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }) => Promise<T>) => Promise<T>
  }
  const cutoff = new Date(Date.now() - days * 86_400_000)
  const { rows } = await pg.raw(`select count(*)::int as n from staff_audit_entry where created_at < ?`, [cutoff])
  const n = Number(rows[0]?.n ?? 0)
  console.log(`${n} activity-log entries are older than ${days} days (${cutoff.toISOString().slice(0, 10)})`)
  if (!confirm) {
    console.log("Dry run. Add --confirm to delete them (take a pg_dump first).")
    return
  }
  const deleted = await pg.transaction(async (trx) => {
    await trx.raw(`select set_config('rapidfire.audit_purge', 'on', true)`)
    const result = await trx.raw(`with gone as (delete from staff_audit_entry where created_at < ? returning 1) select count(*)::int as n from gone`, [cutoff])
    await trx.raw(
      `insert into staff_audit_entry (id, action, outcome, source, summary, created_at, updated_at)
       values (?, 'audit.purged', 'ok', 'explicit', ?, now(), now())`,
      [`stfaud_purge${Date.now().toString(36)}`, `removed ${result.rows[0]?.n ?? 0} entries older than ${days} days`]
    )
    return Number(result.rows[0]?.n ?? 0)
  })
  console.log(`Deleted ${deleted} entries`)
}
