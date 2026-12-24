import { Container, Heading, Table, Text } from "@medusajs/ui"
import { useState } from "react"
import { DailyChart } from "../daily-chart"
import { changeLabel, formatMoney, formatNumber, formatRate, type Overview } from "./analytics-api"

export const ReportSection = ({
  title,
  note,
  children,
}: {
  title: string
  note?: string
  children: React.ReactNode
}) => (
  <Container className="flex flex-col gap-y-4 p-6">
    <div>
      <Heading level="h2">{title}</Heading>
      {note && (
        <Text size="small" className="text-ui-fg-subtle mt-1">
          {note}
        </Text>
      )}
    </div>
    {children}
  </Container>
)

export const ReportTable = ({ headings, rows }: { headings: string[]; rows: (string | number)[][] }) =>
  rows.length ? (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`Report table: ${headings.join(", ")}`}>
      <Table>
        <Table.Header>
          <Table.Row>
            {headings.map((h) => (
              <Table.HeaderCell key={h}>{h}</Table.HeaderCell>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((row, i) => (
            <Table.Row key={i}>
              {row.map((v, j) => (
                <Table.Cell key={j} className="tabular-nums break-words">
                  {v}
                </Table.Cell>
              ))}
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    </div>
  ) : (
    <Text className="text-ui-fg-subtle">No data in this period.</Text>
  )

const DIMENSIONS: Record<string, string> = {
  source: "Source",
  medium: "Medium",
  campaign: "Campaign",
  landing_page: "Landing page",
  device: "Device",
  browser: "Browser",
  os: "Operating system",
  visitor_type: "New vs returning",
  country: "Country",
  region: "Region",
  city: "City",
  asn: "ASN",
  carrier: "Carrier",
}
export const selectClass = "bg-ui-bg-field border-ui-border-base text-ui-fg-base rounded-md border px-3 py-2 text-sm"

export function ReportOverview({ data, previous }: { data: Overview; previous?: Overview }) {
  const [dimension, setDimension] = useState("source")
  const [currency, setCurrency] = useState("USD")
  const [productOrder, setProductOrder] = useState<"views" | "added" | "bought">("views")
  const currentMoney = data.money.find((m) => m.currency === currency)
  const prevMoney = previous?.money.find((m) => m.currency === currency)
  const moneyOptions = [
    ...new Set(["USD", ...data.money.map((m) => m.currency), ...(previous?.money.map((m) => m.currency) ?? [])]),
  ]
  const tiles = [
    {
      label: "Sessions",
      value: formatNumber(data.totals.sessions),
      note: changeLabel(data.totals.sessions, previous?.totals.sessions),
    },
    {
      label: "Visitors",
      value: formatNumber(data.totals.visitors),
      note: changeLabel(data.totals.visitors, previous?.totals.visitors),
    },
    {
      label: "Conversion rate",
      value: formatRate(data.totals.conversion_rate),
      note: previous
        ? `Comparison: ${formatRate(previous.totals.conversion_rate)}`
        : "Visitors with a purchase / visitors",
    },
    {
      label: "Tracked order revenue",
      value: formatMoney(currentMoney?.revenue ?? 0, currency),
      note: previous
        ? changeLabel(currentMoney?.revenue ?? 0, prevMoney?.revenue ?? 0)
        : "Placed orders with purchase events",
    },
    {
      label: "Average order value",
      value: formatMoney(currentMoney?.aov, currency),
      note: previous ? `Comparison: ${formatMoney(prevMoney?.aov, currency)}` : "Per tracked order",
    },
  ]
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Text size="small" className="text-ui-fg-subtle">
          {formatNumber(data.totals.new_visitors)} new · {formatNumber(data.totals.returning_visitors)} returning ·{" "}
          {formatNumber(data.totals.purchases)} tracked orders
        </Text>
        <label className="flex items-center gap-2 text-sm">
          Currency
          <select className={selectClass} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {moneyOptions.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        {tiles.map((t) => (
          <Container className="p-4" key={t.label}>
            <Text size="small" className="text-ui-fg-subtle">
              {t.label}
            </Text>
            <p className="my-2 text-2xl font-semibold tabular-nums">{t.value}</p>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {t.note}
            </Text>
          </Container>
        ))}
      </div>
      <Text size="small" className="text-ui-fg-subtle">
        Revenue is the verified purchase-event order value, excluding orders now canceled. It includes unpaid placed
        orders; use the Sales report for paid sales and refunds. Currencies are never combined. Visitors are browsers,
        not people.
      </Text>
      <ReportSection
        title="Checkout funnel"
        note="Observed steps in order within one session. Missing steps are not inferred. A browser counts once at each step; view_item is stored as product_view."
      >
        <ReportTable
          headings={["Step", "Visitors", "Comparison", "From previous", "Drop-off", "Of product viewers"]}
          rows={data.funnel.map((f, i) => [
            f.stage,
            f.visitors,
            previous?.funnel[i].visitors ?? "Not selected",
            formatRate(f.step_rate),
            f.drop_off ?? "First step",
            formatRate(f.overall_rate),
          ])}
        />
      </ReportSection>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <ReportSection
          title="Traffic breakdown"
          note="Top 20 per dimension. Sessions without a landing event have unknown attribution. Device attributes are the latest recorded profile; place names come from IP/header data, not device reverse geocoding."
        >
          <label className="flex items-center gap-2 text-sm">
            Group by
            <select className={selectClass} value={dimension} onChange={(e) => setDimension(e.target.value)}>
              {Object.entries(DIMENSIONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <ReportTable
            headings={[DIMENSIONS[dimension], "Sessions", "Visitors", "Orders"]}
            rows={data.breakdowns
              .filter((r) => r.dimension === dimension)
              .map((r) => [r.label, r.sessions, r.visitors, r.purchases])}
          />
        </ReportSection>
        <ReportSection
          title="Products"
          note="Top 25 for the selected activity. Bought units use current order lines for tracked purchases. Deleted catalog titles stay unnamed."
        >
          <label className="flex items-center gap-2 text-sm">
            Sort by
            <select
              className={selectClass}
              value={productOrder}
              onChange={(e) => setProductOrder(e.target.value as typeof productOrder)}
            >
              <option value="views">Viewed</option>
              <option value="added">Added</option>
              <option value="bought">Bought</option>
            </select>
          </label>
          <ReportTable
            headings={["Product", "Viewed", "Added units", "Bought units"]}
            rows={[...data.products]
              .sort((a, b) => b[productOrder] - a[productOrder])
              .slice(0, 25)
              .map((p) => [p.title ?? "Unavailable product", p.views, p.added, p.bought])}
          />
        </ReportSection>
        <ReportSection
          title="Searches with zero results"
          note="Event count below; screened terms use the separate daily search-demand counters and require multiple sources. The two datasets have different coverage. Counts only, no searching visitor identities."
        >
          <p className="text-3xl font-semibold tabular-nums">{formatNumber(data.totals.zero_searches)}</p>
          <Text size="small" className="text-ui-fg-subtle">
            {changeLabel(data.totals.zero_searches, previous?.totals.zero_searches)}
          </Text>
          <ReportTable
            headings={["Search term", "Zero results"]}
            rows={data.search_terms.map((r) => [r.term, r.zero_results])}
          />
        </ReportSection>
        <ReportSection
          title="Network privacy signals"
          note="Based on each browser's latest event IP in the period. Unknown privacy flags are not treated as a clean connection. VPN and proxy groups may overlap."
        >
          <ReportTable
            headings={["Signal", "Visitors", "Share with known flag"]}
            rows={[
              [
                "VPN",
                data.network.vpn,
                formatRate(data.network.vpn_known ? (data.network.vpn / data.network.vpn_known) * 100 : null),
              ],
              [
                "Proxy",
                data.network.proxy,
                formatRate(data.network.proxy_known ? (data.network.proxy / data.network.proxy_known) * 100 : null),
              ],
              [
                "Both flags known",
                data.network.known,
                formatRate(data.network.visitors ? (data.network.known / data.network.visitors) * 100 : null),
              ],
            ]}
          />
        </ReportSection>
      </div>
      <ReportSection
        title="Daily activity"
        note="Los Angeles calendar days with retained events. Period visitors are deduplicated across days; daily visitors must not be summed to get the period total."
      >
        <DailyChart daily={data.daily} />
        <div className="max-h-80 overflow-auto">
          <ReportTable
            headings={["Day", "Visitors", "Sessions", "Orders"]}
            rows={data.daily.map((d) => [d.day, d.visitors, d.sessions, d.purchases])}
          />
        </div>
      </ReportSection>
    </>
  )
}
