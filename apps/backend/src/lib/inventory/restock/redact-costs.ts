// Restock responses include saved previews and idempotent apply/undo results.
// Strip cost objects and typed receiving fields at every nesting level, without
// mutating the saved record or the response seen by cost-authorized staff.
export function redactRestockCosts(value: unknown): unknown {
  return redact(value)
}

const REVIEW_MESSAGE = "Stock or receiving details need review by a staff member with cost access."

function redact(value: unknown, skipped = false): unknown {
  if (Array.isArray(value)) return value.map((entry) => redact(entry, skipped))
  if (!value || typeof value !== "object" || value instanceof Date) return value
  const row = value as Record<string, unknown>
  const input = row.input && typeof row.input === "object" ? row.input as Record<string, unknown> : row
  const hasReceivingData = ["cost", "cost_unit", "cost_total_micro", "supplier"].some((key) => input[key] != null && input[key] !== "")
  return Object.fromEntries(Object.entries(row)
    .filter(([key]) => key !== "supplier" && key !== "cost" && !key.startsWith("cost_"))
    // A validation message can quote the typed cost or cost unit. Keep its
    // blocking status and count, but never disclose those saved inputs.
    .map(([key, entry]) => [key, skipped && key === "reason" && entry !== "Not selected." && entry !== "No change."
      // Apply results keep the first validation error but omit its source row.
      ? REVIEW_MESSAGE
      : hasReceivingData && (key === "errors" || key === "warnings") && Array.isArray(entry)
        ? entry.map(() => REVIEW_MESSAGE)
        : redact(entry, key === "skipped")]))
}
