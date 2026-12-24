import { formatStock } from "../weight"
import { type Block, renderDocument, type RenderedEmail } from "../../../modules/email/templates"
import type { EmailRuntimeConfig } from "../../email/config"
import { countStates, sortByUrgency, type StockRow } from "./evaluate"

// The daily low-stock digest for staff: what is at or below its threshold and
// what newly ran out. Pure; the job sends it.

export const LOW_STOCK_DIGEST_TEMPLATE = "staff-low-stock-digest"
export const LOW_STOCK_DIGEST_TRIGGER = "low-stock.digest"

const MAX_LINES = 40

export type DigestContent = {
  out: StockRow[]
  low: StockRow[]
  newly_out: StockRow[]
  no_level: StockRow[]
  counts: { out: number; low: number; no_stock_level: number }
}

/** `newlyOutIds`: items whose availability dropped to zero or below since the last day (from the ledger). */
export function buildDigest(rows: StockRow[], newlyOutIds: ReadonlySet<string>): DigestContent {
  const sorted = sortByUrgency(rows)
  const out = sorted.filter((r) => r.state === "out")
  const low = sorted.filter((r) => r.state === "low")
  const no_level = sorted.filter((r) => r.state === "no_stock_level")
  const counts = countStates(rows)
  return {
    out,
    low,
    newly_out: out.filter((r) => newlyOutIds.has(r.inventory_item_id)),
    no_level,
    counts: { out: counts.out, low: counts.low, no_stock_level: counts.no_stock_level },
  }
}

export function hasContent(d: DigestContent): boolean {
  return d.out.length + d.low.length + d.no_level.length > 0
}

const noLevelLine = (r: StockRow) => `${r.label}${r.sku ? ` [${r.sku}]` : ""}: no stock level at the warehouse yet (enter one in Inventory or Restock by file)`

const line = (r: StockRow) =>
  `${r.label}${r.sku ? ` [${r.sku}]` : ""}: ${r.unit === "g" ? formatStock(r.available * 2, "half_gram") : r.available} available (alert at ${r.threshold}${r.unit === "g" ? " g" : r.is_pool ? ", counted in smallest size" : ""})`

function section(title: string, rows: StockRow[], format: (r: StockRow) => string = line): Block[] {
  if (rows.length === 0) return []
  const shown = rows.slice(0, MAX_LINES).map(format)
  if (rows.length > MAX_LINES) shown.push(`...and ${rows.length - MAX_LINES} more (see Low stock in the admin).`)
  return [{ type: "list", title: `${title} (${rows.length})`, items: shown }]
}

export function renderLowStockDigest(d: DigestContent, dayLabel: string, config: EmailRuntimeConfig): RenderedEmail {
  const blocks: Block[] = [
    {
      type: "p",
      text: `${d.counts.out} out of stock, ${d.counts.low} running low (at or below their alert level) and ${d.counts.no_stock_level} with no stock level.`,
    },
    ...section("Newly out of stock", d.newly_out),
    ...section("Out of stock", d.out.filter((r) => !d.newly_out.includes(r))),
    ...section("Running low", d.low),
    ...section("No stock level", d.no_level, noLevelLine),
    { type: "link", label: "Open the Low stock page in the admin:", url: `${config.backendUrl}/app/low-stock` },
  ]
  return renderDocument(
    {
      subject: `Low stock: ${d.counts.out} out, ${d.counts.low} low, ${d.counts.no_stock_level} no level (${dayLabel})`,
      preheader: `${d.counts.out} out of stock, ${d.counts.low} running low, ${d.counts.no_stock_level} with no stock level.`,
      heading: `Low stock, ${dayLabel}`,
      blocks,
    },
    { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
  )
}
