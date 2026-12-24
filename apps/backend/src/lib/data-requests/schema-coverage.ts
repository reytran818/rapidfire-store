import snapshot from "./__tests__/fixtures/reviewed-schema.json"
import { DATA_INVENTORY, TableTreatment } from "./table-inventory"

export type SchemaColumn = { table_schema?: string; table_name: string; column_name: string }
export const REVIEWED_SCHEMA: Record<string, { columns: string[]; inventoryKey: string }> = snapshot

export function reviewedSchemaRows(): SchemaColumn[] {
  return Object.entries(REVIEWED_SCHEMA).flatMap(([key, table]) => {
    const [table_schema, table_name] = key.split(".")
    return table.columns.map((column_name) => ({ table_schema, table_name, column_name }))
  })
}

// Review all tables, not a heuristic subset of personal-looking column names.
// The schema snapshot contains no rows and never grants a treatment by itself.
export function schemaCoverage(rows: SchemaColumn[], inventory: Record<string, TableTreatment> = DATA_INVENTORY): string[] {
  const tables = new Map<string, string[]>()
  for (const row of rows) {
    const key = `${row.table_schema ?? "public"}.${row.table_name}`
    const columns = tables.get(key) ?? []
    columns.push(row.column_name)
    tables.set(key, columns)
  }
  const missing = new Set<string>()
  for (const [key, columns] of tables) {
    const reviewed = REVIEWED_SCHEMA[key]
    const treatment = reviewed && inventory[reviewed.inventoryKey]
    if (!reviewed || JSON.stringify([...reviewed.columns].sort()) !== JSON.stringify([...columns].sort()) ||
      !treatment || !/\b(delete|anonymi[sz]e|tombstone|keep|retain)\b/i.test(treatment.erase ?? "") || ["find", "disclose", "erase", "writers", "finance", "defer"].some((field) =>
        typeof treatment[field] !== "string" || treatment[field].trim().length < 10)) {
      missing.add(key.split(".")[1])
    }
  }
  return [...missing].sort()
}
