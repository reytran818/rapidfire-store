// Minimal database surface the search code needs. Medusa's PG_CONNECTION
// (a Knex instance) satisfies it; tests pass a fake.

import type { IPricingModuleService } from "@medusajs/framework/types"

export type Db = {
  raw: (sql: string, bindings?: readonly unknown[]) => Promise<unknown>
  /** Writers require a transaction so a shared lock stays on the same connection. */
  transaction?: <T>(work: (tx: Db) => Promise<T>) => Promise<T>
  calculatePrices?: IPricingModuleService["calculatePrices"]
}

export type Row = Record<string, any>

export async function queryRows(db: Db, sql: string, bindings: readonly unknown[] = []): Promise<Row[]> {
  const result = (await db.raw(sql, bindings)) as { rows?: Row[] } | Row[] | undefined
  if (Array.isArray(result)) {
    return result
  }
  return result?.rows ?? []
}

/** A Postgres text[] literal for use as `?::text[]`. */
export function pgTextArray(values: readonly string[]): string {
  return `{${values.map((v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`
}
