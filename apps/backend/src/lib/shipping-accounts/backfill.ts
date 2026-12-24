import { parseCsv } from "../lab-data/csv"

// Backfill of historical orders onto shipping accounts, ONLY from a CSV staff provide (order -> account). Pure parsing
// and planning, unit tested. Nothing is inferred: an order missing from the file is left alone, an unknown order or
// account is a problem, an order named on two lines (by number and by id) is refused, and an order already on another
// account is refused (change it on the order page). The write repeats that last check inside the locked transaction.
// Messages name the spreadsheet line, the field and a category ONLY: never a cell, because a file can hold an email or
// phone in the wrong column and these messages are printed to the server log (review shipping-accounts-4 finding 3).

export type BackfillOrderRef = { display_id: number } | { id: string }
export type BackfillRow = { line: number; order: BackfillOrderRef; account: string }

const ORDER_HEADERS = ["order", "order_number", "order_id", "order_no", "number"]
const ACCOUNT_HEADERS = ["account", "shipping_account", "account_title", "account_id", "title"]

const headerKey = (cell: string) => cell.trim().toLowerCase().replace(/[\s-]+/g, "_")

function orderRef(cell: string): BackfillOrderRef | null {
  const value = cell.trim().replace(/^#/, "")
  if (/^[1-9]\d{0,9}$/.test(value)) return { display_id: Number(value) }
  if (/^order_[A-Za-z0-9]{4,40}$/.test(value)) return { id: value }
  return null
}

const refLabel = (ref: BackfillOrderRef) => ("display_id" in ref ? String(ref.display_id) : ref.id)

export function parseBackfillCsv(text: string): { rows: BackfillRow[]; errors: string[] } {
  let grid: string[][]
  try {
    grid = parseCsv(text)
  } catch {
    // The parser's own message can quote the text around a bad quote: never pass it on.
    return { rows: [], errors: ["The file could not be read as CSV."] }
  }
  const header = (grid[0] ?? []).map(headerKey)
  const orderCol = header.findIndex((h) => ORDER_HEADERS.includes(h))
  const accountCol = header.findIndex((h) => ACCOUNT_HEADERS.includes(h))
  if (orderCol < 0) return { rows: [], errors: ["The file needs an order column (order, order_number or order_id)."] }
  if (accountCol < 0) return { rows: [], errors: ["The file needs an account column (account, shipping_account or account_id)."] }
  const rows: BackfillRow[] = []
  const errors: string[] = []
  const seen = new Map<string, number>()
  grid.slice(1).forEach((cells, i) => {
    const line = i + 2
    const orderCell = (cells[orderCol] ?? "").trim()
    const accountCell = (cells[accountCol] ?? "").trim().replace(/\s+/g, " ")
    if (!orderCell && !accountCell) return
    if (!orderCell) return void errors.push(`Line ${line}: order: empty.`)
    if (!accountCell) return void errors.push(`Line ${line}: account: empty.`)
    const ref = orderRef(orderCell)
    if (!ref) return void errors.push(`Line ${line}: order: not an order number or order id.`)
    const label = refLabel(ref)
    const earlier = seen.get(label)
    if (earlier) return void errors.push(`Line ${line}: order: the same order is already on line ${earlier}.`)
    seen.set(label, line)
    rows.push({ line, order: ref, account: accountCell })
  })
  return { rows, errors }
}

export type BackfillContext = {
  accounts: Array<{ id: string; title: string; status: string }>
  orders: Array<{ id: string; display_id: number | null }>
  /** order id -> account id of its current assignment. */
  current: Record<string, string>
}

export type BackfillPlan = {
  link: Array<{ line: number; order_id: string; display_id: number | null; account_id: string }>
  /** Already on this account. The write step still runs them through the idempotent link repair. */
  unchanged: Array<{ line: number; order_id: string; account_id: string }>
  problems: string[]
}

export function planBackfill(rows: BackfillRow[], ctx: BackfillContext): BackfillPlan {
  const byTitle = new Map(ctx.accounts.map((a) => [a.title.toLowerCase(), a]))
  const byAccountId = new Map(ctx.accounts.map((a) => [a.id, a]))
  const byDisplay = new Map(ctx.orders.filter((o) => o.display_id !== null).map((o) => [o.display_id as number, o]))
  const byOrderId = new Map(ctx.orders.map((o) => [o.id, o]))
  const plan: BackfillPlan = { link: [], unchanged: [], problems: [] }
  // An order named twice (by number on one line and by id on another) is refused on both lines: never two writes.
  const resolved = new Map<string, number>()
  const dupes = new Set<string>()
  for (const row of rows) {
    const order = "display_id" in row.order ? byDisplay.get(row.order.display_id) : byOrderId.get(row.order.id)
    if (!order) continue
    const earlier = resolved.get(order.id)
    if (earlier !== undefined) {
      dupes.add(order.id)
      plan.problems.push(`Line ${row.line}: order: the same order is also on line ${earlier}. Keep one line per order.`)
    } else resolved.set(order.id, row.line)
  }
  for (const row of rows) {
    const order = "display_id" in row.order ? byDisplay.get(row.order.display_id) : byOrderId.get(row.order.id)
    if (!order) {
      plan.problems.push(`Line ${row.line}: order: no such order.`)
      continue
    }
    if (dupes.has(order.id)) continue
    const account = byAccountId.get(row.account) ?? byTitle.get(row.account.toLowerCase())
    if (!account) {
      plan.problems.push(`Line ${row.line}: account: no such shipping account.`)
      continue
    }
    const now = ctx.current[order.id]
    if (now === account.id) plan.unchanged.push({ line: row.line, order_id: order.id, account_id: account.id })
    else if (now) {
      plan.problems.push(`Line ${row.line}: order: already on another shipping account. Change it on the order page instead.`)
    } else plan.link.push({ line: row.line, order_id: order.id, display_id: order.display_id, account_id: account.id })
  }
  return plan
}

/** Category of a failed backfill write, for the log: the error's type code only, never its message (which can quote data). */
export function writeFailureCode(e: unknown): string {
  const type = (e as { type?: unknown } | null)?.type
  return typeof type === "string" && /^[a-z_]{1,40}$/.test(type) ? type : "write_failed"
}
