// Search and the "customer says paid" filter for the Cash App awaiting list. Pure, so it is tested. Matching is on the order
// number, the reference the customer types in the note, the amount and the name the customer reported; nothing else.

export type AwaitingRow = {
  display_id: number | null
  reference: string | null
  amount: string
  customer_reported_name?: string | null
  customer_reported_at?: string | null
}

/** More open payments than this are not returned (the oldest are kept) and the answer says so. */
export const MAX_AWAITING_ROWS = 5000

const norm = (v: string) => v.trim().toLowerCase().replace(/^[#$]/, "")

export function filterAwaiting<T extends AwaitingRow>(rows: readonly T[], opts: { q?: string | null; saysPaid?: boolean }): T[] {
  const q = norm(opts.q ?? "")
  return rows.filter((r) => {
    if (opts.saysPaid && !r.customer_reported_at) return false
    if (!q) return true
    return [String(r.display_id ?? ""), r.reference ?? "", r.amount, r.customer_reported_name ?? ""].some((field) => norm(field).includes(q))
  })
}
