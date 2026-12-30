import { defineRouteConfig } from "@medusajs/admin-sdk"
import { isRefusal } from "../../lib/refusal"
import { Alert, Badge, Button, Checkbox, Container, Heading, Input, Label, Select, Text } from "@medusajs/ui"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { BarList, HeatStrip, profitRows, revenueRows, SplitBar, TrendChart } from "../../components/dashboard/charts"
import { DashboardSkeleton, Kpi, Panel, Segmented } from "../../components/dashboard/parts"
import { dollars, getOverview, number, percent, PERIOD_OPTIONS, rangeLabel, type Overview, type PeriodKey, type ProfitGroup } from "../../lib/dashboard-api"
import { kpiCards, kpiColumns } from "../../lib/dashboard-cards"

// The owner's overview: sales and performance for everyone with reports.view, profit, cost and margin only when the
// server sends them (costs.view). Read-only. One request per period; every number comes from the Sales report's maths.

// Literal class names so Tailwind keeps them.
const KPI_COLS = { 3: "xl:grid-cols-3", 4: "xl:grid-cols-4", 5: "xl:grid-cols-5" } as const

type Mode = "revenue" | "profit"
const MODES: ReadonlyArray<{ key: Mode; label: string }> = [
  { key: "revenue", label: "Revenue" },
  { key: "profit", label: "Profit" },
]

const ProfitTable = ({ rows, empty }: { rows: ProfitGroup[]; empty: string }) =>
  rows.length === 0 ? (
    <Text size="small" className="text-ui-fg-subtle py-4">{empty}</Text>
  ) : (
    <ul className="divide-ui-border-base flex flex-col divide-y">
      {rows.map((g) => (
        <li key={g.key} className="flex items-center justify-between gap-x-3 py-2">
          <Text size="small" leading="compact" className="min-w-0 truncate" title={g.title}>{g.title}</Text>
          <span className="flex shrink-0 items-center gap-x-3">
            <Text size="small" leading="compact" className={`tabular-nums ${g.profit_cents < 0 ? "text-ui-fg-error" : "text-ui-fg-subtle"}`}>{dollars(g.profit_cents)}</Text>
            <Badge size="2xsmall" color={g.margin_percent !== null && g.margin_percent < 0 ? "red" : g.margin_percent !== null && g.margin_percent >= 40 ? "green" : "grey"} className="tabular-nums">
              {percent(g.margin_percent)}
            </Badge>
          </span>
        </li>
      ))}
    </ul>
  )

/** A ranked card with a Revenue/Profit switch when profit is available. */
const RankCard = ({ title, revenue, profit, unknown, empty }: { title: string; revenue: Overview["top_products"]; profit?: ProfitGroup[]; unknown?: ProfitGroup[]; empty: string }) => {
  const [mode, setMode] = useState<Mode>("revenue")
  const profitMode = !!profit && mode === "profit"
  const showing = profit && profitMode ? profitRows(profit) : revenueRows(revenue)
  return (
    <Container className="flex flex-col gap-y-4 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level="h2">{title}</Heading>
        {profit && <Segmented<Mode> label={`${title}: rank by`} options={MODES} value={mode} onChange={setMode} />}
      </div>
      <BarList rows={showing} empty={profitMode ? "No sales with known cost in this period." : empty} />
      {profitMode && unknown && unknown.length > 0 && (
        <div className="border-ui-border-base border-t pt-3">
          <Text size="xsmall" weight="plus" className="text-ui-fg-subtle">Cost unknown, not ranked</Text>
          <ul className="mt-1.5 flex flex-col gap-y-1">
            {unknown.map((g) => (
              <li key={g.key} className="flex items-baseline justify-between gap-x-3">
                <Text size="small" leading="compact" className="truncate" title={g.title}>{g.title}</Text>
                <Text size="small" leading="compact" className="text-ui-fg-subtle shrink-0 tabular-nums">{dollars(g.revenue_cents)} in sales</Text>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Container>
  )
}

const DashboardPage = () => {
  const [period, setPeriod] = useState<PeriodKey>("last_30_days")
  const [custom, setCustom] = useState({ from: "", to: "" })
  const [basis, setBasis] = useState<"placed" | "cash">("placed")
  const [includeLegacy, setIncludeLegacy] = useState(true)
  const [excludeTesters, setExcludeTesters] = useState(true)
  // "Refresh now" asks the server to read the order facts again (bypassing its one-minute cache) for that one request.
  const freshNext = useRef(false)

  const customReady = period !== "custom" || (custom.from !== "" && custom.to !== "")
  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["dashboard-overview", period, custom.from, custom.to, basis, includeLegacy, excludeTesters],
    queryFn: () => {
      const fresh = freshNext.current
      freshNext.current = false
      return getOverview({ period, ...custom, basis, include_legacy: includeLegacy, exclude_testers: excludeTesters, fresh })
    },
    enabled: customReady,
    placeholderData: keepPreviousData,
  })

  const cards = useMemo(() => (data ? kpiCards(data) : []), [data])
  const profit = data?.profit && data.profit.available ? data.profit : null
  const trend = useMemo(() => {
    if (!data) return []
    const byKey = new Map(profit?.series.map((s) => [s.day, s.gross_profit_cents]) ?? [])
    return data.series.points.map((p) => ({ ...p, profit_cents: profit ? byKey.get(p.key) ?? 0 : null }))
  }, [data, profit])

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="flex flex-col gap-y-4 px-6 py-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Heading level="h1">Dashboard</Heading>
            <Text size="small" className="text-ui-fg-subtle mt-1">
              {data ? (
                <>
                  {rangeLabel(data.range)} compared with {rangeLabel(data.previous_range)}. Paid orders only; Los Angeles days. As of{" "}
                  {new Date(data.as_of).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.
                </>
              ) : (
                "Sales, performance and profit for the period you choose."
              )}
            </Text>
          </div>
          <div className="flex items-center gap-2">
            {isFetching && !isLoading && <Text size="xsmall" className="text-ui-fg-subtle" role="status">Updating…</Text>}
            <Button variant="secondary" size="small" onClick={() => { freshNext.current = true; void refetch() }}>
              Refresh now
            </Button>
            <Button variant="transparent" size="small" asChild>
              <Link to="/sales-report">Sales report</Link>
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<PeriodKey> label="Period" options={PERIOD_OPTIONS} value={period} onChange={setPeriod} />
          {period === "custom" && (
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="dash-from" size="small" className="sr-only">From</Label>
              <Input id="dash-from" type="date" size="small" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} aria-label="From" />
              <Text size="small" className="text-ui-fg-subtle">to</Text>
              <Label htmlFor="dash-to" size="small" className="sr-only">To</Label>
              <Input id="dash-to" type="date" size="small" value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} aria-label="To" />
            </div>
          )}
          <div className="w-44">
            <Select value={basis} onValueChange={(v) => setBasis(v as "placed" | "cash")} size="small">
              <Select.Trigger aria-label="Count money by">
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="placed">By order date</Select.Item>
                <Select.Item value="cash">By payment date</Select.Item>
              </Select.Content>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="dash-legacy" checked={includeLegacy} onCheckedChange={(v) => setIncludeLegacy(v === true)} />
            <Label htmlFor="dash-legacy" size="small">Include imported orders</Label>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="dash-testers" checked={excludeTesters} onCheckedChange={(v) => setExcludeTesters(v === true)} />
            <Label htmlFor="dash-testers" size="small">Leave out testers</Label>
          </div>
        </div>
      </Container>

      {!customReady && <Alert>Choose both dates for a custom period.</Alert>}
      {error && (
        <Alert variant="error" dismissible={false}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>The dashboard could not load: {(error as Error).message}</span>
            {!isRefusal(error) && <Button size="small" variant="secondary" onClick={() => refetch()}>Try again</Button>}
          </div>
        </Alert>
      )}
      {isLoading && customReady && <DashboardSkeleton />}

      {data && (
        <div className={`flex flex-col gap-y-3 transition-opacity ${isFetching ? "opacity-70" : ""}`}>
          <div className={`grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3 ${KPI_COLS[kpiColumns(cards.length)]}`}>
            {cards.map((c) => <Kpi key={c.id} card={c} />)}
          </div>

          {profit && !profit.complete && (
            <Alert variant="warning" dismissible={false}>
              Profit covers {dollars(profit.costed.sales_cents)} of {dollars(data.kpis.revenue.current)} in sales.{" "}
              {profit.incomplete_products > 0 && <>Cost incomplete for {number(profit.incomplete_products)} product{profit.incomplete_products === 1 ? "" : "s"}. </>}
              {profit.uncosted.imported_orders > 0 && <>{number(profit.uncosted.imported_orders)} imported orders have no cost. </>}
              {profit.delivery.unknown_orders > 0 && <>{number(profit.delivery.unknown_orders)} orders have no delivery cost. </>}
              <Link to="/product-costs" className="text-ui-fg-base font-medium underline outline-none focus-visible:shadow-borders-focus">Enter costs</Link>
            </Alert>
          )}
          {data.profit && !data.profit.available && (
            <Alert dismissible={false}>Profit is counted by order date only. Switch to "By order date" to see gross profit and margins.</Alert>
          )}

          <Panel
            title={profit ? "Revenue and gross profit" : "Revenue"}
            subtitle={
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="flex items-center gap-x-1.5"><span className="bg-ui-fg-interactive size-2.5 rounded-sm" aria-hidden />Revenue per {data.series.granularity}</span>
                {profit && <span className="flex items-center gap-x-1.5"><span className="bg-ui-tag-green-icon h-0.5 w-3 rounded" aria-hidden />Gross profit (sales with known cost)</span>}
              </span>
            }
          >
            {data.kpis.orders.current === 0 && data.series.points.every((p) => p.revenue_cents === 0) ? (
              <Text size="small" className="text-ui-fg-subtle py-10 text-center">No paid orders in this period yet.</Text>
            ) : (
              <TrendChart points={trend} granularity={data.series.granularity} showProfit={!!profit} />
            )}
          </Panel>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
            <Panel title="When orders come in" subtitle="Paid orders by weekday and hour, Los Angeles time" className="xl:col-span-2">
              <HeatStrip grid={data.heat.grid} max={data.heat.max} byHour={data.heat.by_hour} byWeekday={data.heat.by_weekday} />
            </Panel>
            <div className="flex flex-col gap-3">
              <Panel title="Payment methods">
                <SplitBar
                  rows={data.methods.map((m) => ({ key: m.method, label: m.label, orders: m.orders, revenue_cents: m.revenue_cents, share: m.share }))}
                  empty="No paid orders."
                />
              </Panel>
              <Panel title="Delivery">
                <SplitBar rows={data.delivery} empty="No paid orders." />
              </Panel>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <RankCard title="Top products" revenue={data.top_products} profit={profit?.top_products} unknown={profit?.cost_unknown.products} empty="No sales in this period." />
            <RankCard title="Top brands" revenue={data.top_brands} profit={profit?.top_brands} unknown={profit?.cost_unknown.brands} empty="No sales in this period." />
            <RankCard title="Top categories" revenue={data.top_categories} profit={profit?.top_categories} unknown={profit?.cost_unknown.categories} empty="No sales in this period." />
          </div>
          <Text size="xsmall" className="text-ui-fg-subtle -mt-1 px-1">
            Revenue rankings use line prices before order discounts, like the Sales report; profit rankings use each line's share of the order's net revenue.
          </Text>

          {profit && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 xl:grid-cols-4">
              <Panel title="Margin by category" subtitle="On sales with known cost">
                <ProfitTable rows={profit.margin_by_category} empty="No costed sales yet." />
              </Panel>
              <Panel title="Best margin">
                <ProfitTable rows={profit.lists.best} empty="No costed sales yet." />
              </Panel>
              <Panel title="Lowest margin">
                <ProfitTable rows={profit.lists.worst} empty="Not enough costed products to compare." />
              </Panel>
              <Panel title="Losing money" action={{ label: "Product costs", to: "/product-costs" }}>
                <ProfitTable rows={profit.lists.losing} empty="No product is selling below cost." />
              </Panel>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <Panel
              title="Best sellers running low"
              subtitle={`${number(data.low_stock.out)} out of stock · ${number(data.low_stock.low)} low · ${number(data.low_stock.no_stock_level)} with no stock level, store-wide`}
              action={{ label: "Low stock", to: "/low-stock" }}
            >
              {data.best_sellers_low_stock.length === 0 ? (
                <Text size="small" className="text-ui-fg-subtle py-4">None of this period's best sellers is low or out.</Text>
              ) : (
                <ul className="divide-ui-border-base flex flex-col divide-y">
                  {data.best_sellers_low_stock.map((r) => (
                    <li key={r.product_id} className="flex items-center justify-between gap-x-3 py-2">
                      <Link to={`/products/${r.product_id}`} className="text-ui-fg-base hover:text-ui-fg-interactive-hover hover:underline txt-compact-small min-w-0 truncate rounded outline-none focus-visible:shadow-borders-focus">{r.title}</Link>
                      <span className="flex shrink-0 items-center gap-x-2">
                        <Text size="xsmall" className="text-ui-fg-subtle tabular-nums">{dollars(r.revenue_cents)} sold</Text>
                        <Badge size="2xsmall" color={r.state === "out" ? "red" : "orange"}>
                          {r.state === "out" ? "Out" : r.state === "low" ? `Low: ${number(r.available)} ${r.unit === "g" ? "g" : "left"}` : "No level"}
                        </Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title="Largest orders" subtitle="Biggest paid orders of the period">
              {data.large_orders.length === 0 ? (
                <Text size="small" className="text-ui-fg-subtle py-4">No paid orders in this period.</Text>
              ) : (
                <ul className="divide-ui-border-base flex flex-col divide-y">
                  {data.large_orders.map((o) => (
                    <li key={o.id} className="flex items-center justify-between gap-x-3 py-2">
                      <span className="flex min-w-0 items-center gap-x-2">
                        <Link to={`/orders/${o.id}`} className="text-ui-fg-interactive-hover hover:underline txt-compact-small-plus rounded outline-none focus-visible:shadow-borders-focus">#{o.number}</Link>
                        <Text size="xsmall" className="text-ui-fg-subtle">{rangeLabel({ from: o.day, to: o.day })}</Text>
                        {o.legacy && <Badge size="2xsmall">Imported</Badge>}
                      </span>
                      <Text size="small" weight="plus" className="shrink-0 tabular-nums">{dollars(o.total_cents)}</Text>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <Text size="xsmall" className="text-ui-fg-subtle px-1">
            {data.summary.excluded.testers > 0 && `${number(data.summary.excluded.testers)} tester order(s) left out. `}
            {data.summary.options.include_legacy && data.summary.by_origin.imported.orders > 0 && `${number(data.summary.by_origin.imported.orders)} imported order(s) included. `}
            {data.conversion.percent === null && "Visitor conversion appears once visitor counting has data. "}
            Awaiting payment: {number(data.summary.unpaid.orders)} order(s), {dollars(data.summary.unpaid.cents)}.
          </Text>
        </div>
      )}
    </div>
  )
}

// No label: this page is reached from the Insights/Team landing page, Today and the page finder (the URL is unchanged).
export const config = defineRouteConfig({})

export default DashboardPage
