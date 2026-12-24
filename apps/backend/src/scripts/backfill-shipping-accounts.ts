import { readFileSync } from "node:fs"
import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { parseBackfillCsv, planBackfill, writeFailureCode } from "../lib/shipping-accounts/backfill"
import { assignOrder, loadAccounts, loadCurrentRows, rehashDigests } from "../lib/shipping-accounts/service"

// Links existing orders to shipping accounts ONLY from a CSV staff provide (order -> account). Never guesses: an order
// not in the file is left alone, unknown orders or accounts are reported, an order already on another account is
// refused (change it on the order page). Prints line numbers, fields, categories and counts only: never a cell.
//   npx medusa exec ./src/scripts/backfill-shipping-accounts.ts -- --file=/path/to/orders.csv            dry run
//   npx medusa exec ./src/scripts/backfill-shipping-accounts.ts -- --file=/path/to/orders.csv --confirm  writes
// CSV columns: order (number like 1042 or an order id), account (title or account id). Take a pg_dump first.
// Rehash: recompute the keyed match digests of rows made with another SHIPPING_ACCOUNTS_MATCH_KEY (or the old unkeyed
// ones) from the orders themselves. Counts only; dry run unless --confirm.
//   npx medusa exec ./src/scripts/backfill-shipping-accounts.ts -- --rehash             dry run
//   npx medusa exec ./src/scripts/backfill-shipping-accounts.ts -- --rehash --confirm   writes
export default async function backfillShippingAccounts({ container, args }: ExecArgs) {
  const argv = [...(args ?? []), ...process.argv.slice(2)]
  const confirm = argv.includes("--confirm")
  if (argv.includes("--rehash")) {
    const out = await rehashDigests(container, { confirm })
    console.log(`[shipping-backfill] ${confirm ? "REHASHED" : "DRY RUN rehash"}: stale_rows=${out.stale_rows} recomputed=${out.recomputed} order_missing=${out.order_missing} stale_reassignments=${out.stale_reassignments} reassignments_rewritten=${out.reassignments_rewritten}`)
    if (!confirm) console.log("Dry run. Nothing written. Add --confirm to write.")
    return
  }
  const file = argv.find((a) => a.startsWith("--file="))?.slice("--file=".length)
  if (!file) throw new Error("Pass --file=<csv of order,account>.")
  const parsed = parseBackfillCsv(readFileSync(file, "utf8"))
  for (const e of parsed.errors) console.log(`[shipping-backfill] ${e}`)
  if (parsed.errors.length) throw new Error(`${parsed.errors.length} problem(s) in the file; nothing was written.`)

  const query = container.resolve<{ graph(input: unknown): Promise<{ data: Array<Record<string, unknown>> }> }>(ContainerRegistrationKeys.QUERY)
  const displayIds = parsed.rows.flatMap((r) => ("display_id" in r.order ? [r.order.display_id] : []))
  const ids = parsed.rows.flatMap((r) => ("id" in r.order ? [r.order.id] : []))
  const orders: Array<{ id: string; display_id: number | null }> = []
  for (const filters of [displayIds.length ? { display_id: displayIds } : null, ids.length ? { id: ids } : null]) {
    if (!filters) continue
    const { data } = await query.graph({ entity: "order", fields: ["id", "display_id"], filters })
    for (const o of data) orders.push({ id: o.id as string, display_id: (o.display_id as number | null) ?? null })
  }
  const accounts = await loadAccounts(container)
  const current = Object.fromEntries((await loadCurrentRows(container)).map((r) => [r.order_id, r.account_id]))
  const plan = planBackfill(parsed.rows, { accounts, orders, current })
  for (const p of plan.problems) console.log(`[shipping-backfill] ${p}`)
  console.log(`[shipping-backfill] ${confirm ? "WRITING" : "DRY RUN"}: rows=${parsed.rows.length} to_link=${plan.link.length} unchanged=${plan.unchanged.length} problems=${plan.problems.length}`)
  if (!confirm) {
    console.log("Dry run. Nothing written. Fix the problems, then add --confirm.")
    return
  }
  if (plan.problems.length) throw new Error("Fix the problems first; nothing was written.")
  // Each write repeats the "not already on another account" check inside the locked transaction, so an order assigned
  // on the order page after the dry run is refused here instead of being replaced.
  // The assignment row (saved) and its order/customer links are counted apart: a saved row whose link write failed keeps
  // its durable marker and is listed as pending repair (Repair links on the Shipping accounts page fixes it).
  let saved = 0
  let linksOk = 0
  const refused: string[] = []
  const pending: string[] = []
  // Lines already on their account go through the same idempotent write and link repair: an earlier run may have saved
  // the row but failed its links, and only a retry of the same file reaches them (review shipping-accounts-6 finding 1).
  const items = [...plan.link, ...plan.unchanged].sort((a, b) => a.line - b.line)
  for (const item of items) {
    try {
      const out = await assignOrder(container, { order_id: item.order_id, account_id: item.account_id, reason: "Backfill from staff file", actor: null, source: "backfill" })
      if (!out.unchanged) saved++
      if (out.links === "ok") linksOk++
      else pending.push(`Line ${item.line}: saved, links pending repair (link_write_failed).`)
    } catch (e) {
      // Never the error's message: it can quote order data. Line and type code only.
      refused.push(`Line ${item.line}: refused (${writeFailureCode(e)}).`)
    }
  }
  for (const r of refused) console.log(`[shipping-backfill] ${r}`)
  for (const p of pending) console.log(`[shipping-backfill] ${p}`)
  console.log(`[shipping-backfill] DONE: saved=${saved} links_ok=${linksOk} links_pending=${pending.length} refused=${refused.length}`)
}
