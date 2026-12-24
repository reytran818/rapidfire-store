import { formatQuantityTotals } from "../../../../lib/forecasting/quantities"
import { Container, Text } from "@medusajs/ui"
import type { ReactNode } from "react"
import { formatMoney, type ForecastSummary } from "../forecast-api"

const Tile = ({ label, value, detail, onClick }: { label: string; value: ReactNode; detail: ReactNode; onClick?: () => void }) => (
  <Container className="p-0">
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className="flex h-full w-full flex-col gap-y-1 rounded-lg px-5 py-4 text-left transition-colors hover:bg-ui-bg-base-hover disabled:hover:bg-transparent focus-visible:shadow-borders-focus outline-none"
    >
      <Text size="small" leading="compact" className="text-ui-fg-subtle">
        {label}
      </Text>
      <span className="text-ui-fg-base text-2xl font-semibold tabular-nums">{value}</span>
      <Text size="xsmall" leading="compact" className="text-ui-fg-muted">
        {detail}
      </Text>
    </button>
  </Container>
)

export const KpiTiles = ({ summary, onView }: { summary: ForecastSummary; onView: (view: string) => void }) => {
  const ld = summary.lost_demand
  const waiting = typeof ld.waiting_requests === "number" ? ld.waiting_requests : null
  const lostSignals = ld.stockout_items + ld.abandoned_carts + ld.zero_result_searches + ld.low_result_searches + (typeof waiting === "number" ? waiting : 0)
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Tile
        label="Items to reorder now"
        value={summary.needs_reorder}
        detail={`${summary.quantity_totals ? formatQuantityTotals(summary.quantity_totals.suggested) : `${summary.suggested_units} units`} suggested · ${summary.reorder_confidence.low} low confidence`}
        onClick={() => onView("needs_reorder")}
      />
      <Tile
        label="Stock-out risk this week"
        value={summary.stockout_risk_7d}
        detail={`under 7 days of cover · ${summary.out_of_stock_with_demand} already out with demand`}
        onClick={() => onView("stockout_risk")}
      />
      <Tile
        label="Slow-mover value tied up"
        value={formatMoney(summary.slow_mover_value)}
        detail={`${summary.slow_movers} slow movers · dead stock ${formatMoney(summary.dead_stock_value)} (${summary.dead_stock} items), at retail`}
        onClick={() => onView("slow_movers")}
      />
      <Tile
        label="Lost-demand signals"
        value={lostSignals}
        detail={`${ld.stockout_items} out with demand · ${summary.quantity_totals ? formatQuantityTotals(summary.quantity_totals.abandoned) : `${ld.abandoned_cart_units} units`} in abandoned carts · ${ld.zero_result_searches} zero-result searches${typeof waiting === "number" ? ` · ${waiting} waiting for back-in-stock emails` : ""}`}
        onClick={() => onView("lost_demand")}
      />
    </div>
  )
}
