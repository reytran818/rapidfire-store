import { isCoaBacked } from "./agent-signals"

// Keeps `lab_certified` in step with the certificate facts on every strain-profile write, so the store can read
// the flag without the internal columns. Pure: the strain module service calls it on create and update.

const FACT_KEYS = ["data_source", "coa_url", "lab_tested_at"] as const

const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value))

/**
 * Rows that write a certificate fact get `lab_certified` derived from the stored row merged with the write
 * (a partial update keeps the stored source). A row with an explicit `lab_certified`, or no fact, is left as given.
 * Input rows are not mutated.
 */
export function withLabCertified(
  rows: Array<Record<string, unknown>>,
  existingById: Record<string, Record<string, unknown>>
): Array<Record<string, unknown>> {
  return rows.map((row) => {
    if ("lab_certified" in row || !FACT_KEYS.some((key) => key in row)) return { ...row }
    const stored = (typeof row.id === "string" ? existingById[row.id] : undefined) ?? {}
    const merged = { ...stored, ...row }
    const certified = isCoaBacked({
      state: { coa_url: text(merged.coa_url), lab_tested_at: text(merged.lab_tested_at) } as never,
      meta: { data_source: (merged.data_source as "manual" | "bulk_upload" | "coa_ai" | null | undefined) ?? null },
      appliedExtraction: false,
    })
    return { ...row, lab_certified: certified }
  })
}
