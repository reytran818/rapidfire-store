import { Alert, Button, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { lazy, Suspense, useState } from "react"
import { useStaffMe } from "../../../../lib/staff-api"
import { getIpinfoHealth, ipinfoLine } from "../../visitors-api"
import { analyticsUrl, getAnalytics, type Filters } from "./analytics-api"
import { ReportOverview, ReportSection, ReportTable, selectClass } from "./report-overview"
const OfflineMap = lazy(() => import("./offline-map.js").then((m) => ({ default: m.OfflineMap })))

const TABS = {
  overview: "Dashboard",
  visitors: "Visitor heatmap",
  orders: "Order heatmap",
  explorer: "Event explorer",
  records: "Visitor records",
}
type Tab = keyof typeof TABS
const EVENTS = [
  "page_view",
  "view_item",
  "view_item_list",
  "select_item",
  "search",
  "add_to_cart",
  "remove_from_cart",
  "view_cart",
  "begin_checkout",
  "add_shipping_info",
  "add_payment_info",
  "purchase",
  "view_promotion",
  "select_promotion",
  "lead",
  "contact",
  "age_gate",
  "address_set",
  "product_sheet_open",
  "size_pick",
  "filter_used",
  "sort_used",
  "cart_open",
  "quantity_change",
  "promo_code",
  "checkout_step",
  "payment_method",
  "order_error",
  "share",
  "recent_search",
  "tab_bar",
  "scroll_depth",
  "login",
  "signup",
  "device_location",
]

function defaultRange(): Filters {
  const to = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date())
  const first = new Date(`${to}T12:00:00Z`)
  first.setUTCDate(first.getUTCDate() - 29)
  return { from: first.toISOString().slice(0, 10), to, compare: "previous", compare_from: "", compare_to: "" }
}

export function AnalyticsDashboard({ records }: { records: React.ReactNode }) {
  const staff = useStaffMe()
  const allowed =
    !!staff.data &&
    ["owner", "manager"].includes(staff.data.role ?? "") &&
    staff.data.permissions.includes("visitors.view")
  const [tab, setTab] = useState<Tab>("overview")
  const [draft, setDraft] = useState<Filters>(defaultRange)
  const [range, setRange] = useState(draft)
  const [cohort, setCohort] = useState("all")
  const [device, setDevice] = useState("all")
  const [weight, setWeight] = useState("count")
  const [currency, setCurrency] = useState("USD")
  const [event, setEvent] = useState("")
  const [param, setParam] = useState("")
  const [value, setValue] = useState("")
  const [explore, setExplore] = useState<Filters>({})
  const [offset, setOffset] = useState(0)
  const filters: Filters = {
    ...range,
    compare: tab === "overview" ? range.compare : "none",
    view: tab,
    ...(tab === "visitors" ? { cohort, device } : {}),
    ...(tab === "orders" ? { weight, currency } : {}),
    ...(tab === "explorer" ? { ...explore, offset: String(offset) } : {}),
  }
  const query = useQuery({
    queryKey: ["visitor-analytics", filters],
    queryFn: () => getAnalytics(filters),
    enabled: allowed && tab !== "records",
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  })
  const data = query.data
  const ipHealth = useQuery({
    queryKey: ["visitor-ipinfo-health"],
    queryFn: getIpinfoHealth,
    enabled: allowed && tab === "visitors",
    retry: false,
  })
  const setDate = (key: string, value: string) => setDraft((v) => ({ ...v, [key]: value }))
  if (staff.isLoading) return <Container aria-busy="true">Checking analytics access...</Container>
  if (staff.error) return <Alert variant="error">Could not check staff access. Reload to retry.</Alert>
  if (!allowed)
    return (
      <Container>
        <Heading level="h1">Visitors</Heading>
        <Text>Analytics requires an assigned owner or manager account.</Text>
      </Container>
    )
  return (
    <div data-analytics-root className="flex flex-col gap-4">
      <Container className="flex flex-col gap-4 p-6">
        <div>
          <Heading level="h1">Visitors & analytics</Heading>
          <Text className="text-ui-fg-subtle mt-1">
            Understand visits, checkout progress and where orders are placed.
          </Text>
        </div>
        <div
          role="tablist"
          aria-label="Analytics views"
          className="flex flex-wrap gap-2"
          onKeyDown={(e) => {
            const keys = Object.keys(TABS) as Tab[]
            const current = keys.indexOf(tab)
            const index =
              e.key === "ArrowRight"
                ? (current + 1) % keys.length
                : e.key === "ArrowLeft"
                  ? (current + keys.length - 1) % keys.length
                  : e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? keys.length - 1
                      : null
            if (index !== null) {
              e.preventDefault()
              setTab(keys[index])
              setOffset(0)
              document.getElementById(`analytics-tab-${keys[index]}`)?.focus()
            }
          }}
        >
          {Object.entries(TABS).map(([key, label]) => (
            <Button
              key={key}
              id={`analytics-tab-${key}`}
              role="tab"
              tabIndex={tab === key ? 0 : -1}
              aria-selected={tab === key}
              aria-controls="analytics-panel"
              variant="secondary"
              className={tab === key ? "ring-ui-border-interactive font-semibold ring-2" : undefined}
              onClick={() => {
                setTab(key as Tab)
                setOffset(0)
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        {tab !== "records" && (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              setRange({ ...draft })
              setOffset(0)
            }}
          >
            <label className="flex flex-col gap-1 text-sm">
              From
              <input
                type="date"
                required
                className={selectClass}
                value={draft.from}
                onChange={(e) => setDate("from", e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Through
              <input
                type="date"
                required
                className={selectClass}
                value={draft.to}
                onChange={(e) => setDate("to", e.target.value)}
              />
            </label>
            {tab === "overview" && (
              <label className="flex flex-col gap-1 text-sm">
                Compare
                <select
                  className={selectClass}
                  value={draft.compare}
                  onChange={(e) => setDate("compare", e.target.value)}
                >
                  <option value="previous">Previous period</option>
                  <option value="custom">Custom period</option>
                  <option value="none">No comparison</option>
                </select>
              </label>
            )}
            {tab === "overview" && draft.compare === "custom" && (
              <>
                <label className="flex flex-col gap-1 text-sm">
                  Compare from
                  <input
                    type="date"
                    required
                    className={selectClass}
                    value={draft.compare_from}
                    onChange={(e) => setDate("compare_from", e.target.value)}
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  Compare through
                  <input
                    type="date"
                    required
                    className={selectClass}
                    value={draft.compare_to}
                    onChange={(e) => setDate("compare_to", e.target.value)}
                  />
                </label>
              </>
            )}
            <Button type="submit" variant="secondary">
              Apply dates
            </Button>
          </form>
        )}
      </Container>
      <div
        role="tabpanel"
        id="analytics-panel"
        aria-labelledby={`analytics-tab-${tab}`}
        className="flex flex-col gap-4"
      >
        {tab === "records" ? (
          records
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
              <Text size="small" className="text-ui-fg-subtle">
                {range.from} through {range.to} · America/Los_Angeles · Up to 366 days
              </Text>
              <Button
                variant="secondary"
                disabled={!data || query.isFetching}
                onClick={() => window.location.assign(analyticsUrl(filters, true))}
              >
                Export this view (CSV)
              </Button>
            </div>
            {data && !data.tracking_enabled && (
              <Alert variant="info">
                Tracking is off. Existing data can be analyzed; no new visitor events are collected.
              </Alert>
            )}
            {data && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                Event retention: {data.retention_days} days. Reports cover retained live events only; expired
                history is not reconstructed.{" "}
                {data.range.compare_from && tab === "overview"
                  ? `Comparison: ${data.range.compare_from} through ${data.range.compare_to}.`
                  : ""}
              </Text>
            )}
            {tab === "visitors" && (
              <Container className="flex flex-wrap gap-4 p-4">
                <label className="flex items-center gap-2 text-sm">
                  Visitors
                  <select className={selectClass} value={cohort} onChange={(e) => setCohort(e.target.value)}>
                    <option value="all">All visitors</option>
                    <option value="add_to_cart">Added to cart</option>
                    <option value="purchase">Purchased</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  Device
                  <select className={selectClass} value={device} onChange={(e) => setDevice(e.target.value)}>
                    {["all", "mobile", "desktop", "tablet", "unknown"].map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </select>
                </label>
                <Text size="xsmall" className="text-ui-fg-subtle w-full">
                  {ipHealth.data
                    ? ipinfoLine(ipHealth.data)
                    : ipHealth.error
                      ? "IP enrichment status is unavailable."
                      : "Checking IP enrichment status..."}
                </Text>
              </Container>
            )}
            {tab === "orders" && (
              <Container className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2 text-sm">
                    Weight
                    <select
                      className={selectClass}
                      value={weight}
                      onChange={(e) => setWeight(e.target.value)}
                    >
                      <option value="count">Order count</option>
                      <option value="revenue">Order revenue</option>
                    </select>
                  </label>
                  {weight === "revenue" && (
                    <label className="flex items-center gap-2 text-sm">
                      Currency
                      <input
                        className={selectClass}
                        value={currency}
                        maxLength={3}
                        onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                      />
                    </label>
                  )}
                </div>
                <Text size="small" className="text-ui-fg-subtle">
                  All placed, non-canceled, non-draft orders by creation date, independent of tracking.
                  Revenue is original order value, including unpaid orders; refunds are not deducted. Only US
                  shipping ZIPs with a Census representative point are mapped.
                </Text>
              </Container>
            )}
            {tab === "explorer" && (
              <ReportSection
                title="Event explorer"
                note="Recorded event/parameter combinations, including purchases whose orders were later canceled. No IPs, visitor identities, addresses or raw device coordinates. Showing at most 50 combinations per page."
              >
                <form
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={(e) => {
                    e.preventDefault()
                    setExplore({ event, ...(param ? { param, value } : {}) })
                    setOffset(0)
                  }}
                >
                  <label className="flex flex-col gap-1 text-sm">
                    Event
                    <select
                      className={selectClass}
                      value={event}
                      onChange={(e) => {
                        setEvent(e.target.value)
                        setParam("")
                        setValue("")
                      }}
                    >
                      <option value="">All events</option>
                      {EVENTS.map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    Parameter
                    <input
                      className={selectClass}
                      value={param}
                      onChange={(e) => setParam(e.target.value)}
                      placeholder="e.g. pct"
                      maxLength={40}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    Equals
                    <input
                      className={selectClass}
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                      placeholder="e.g. 50"
                      maxLength={80}
                    />
                  </label>
                  <Button type="submit" variant="secondary">
                    Apply event filters
                  </Button>
                </form>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  Examples: scroll_depth / pct / 50; checkout_step / step / payment; promo_code / ok / false.
                  Choose an event before filtering its parameter.
                </Text>
                {data?.explorer && (
                  <>
                    <ReportTable
                      headings={["Event", "Parameters", "Events", "Visitors"]}
                      rows={data.explorer.rows.map((r) => [
                        r.event,
                        JSON.stringify(r.params),
                        r.events,
                        r.visitors,
                      ])}
                    />
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        disabled={offset === 0 || query.isFetching}
                        onClick={() => setOffset(Math.max(0, offset - 50))}
                      >
                        Previous page
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={!data.explorer.has_more || offset >= 10000 || query.isFetching}
                        onClick={() => setOffset(offset + 50)}
                      >
                        Next page
                      </Button>
                    </div>
                  </>
                )}
              </ReportSection>
            )}
            {query.isFetching && (
              <Container aria-busy="true">
                <Text role="status">Loading analytics...</Text>
              </Container>
            )}
            {query.error && (
              <Alert variant="error">
                {query.error.message}{" "}
                <button type="button" className="underline" onClick={() => query.refetch()}>
                  Retry
                </button>
              </Alert>
            )}
            {!query.isFetching && data?.overview && (
              <ReportOverview data={data.overview} previous={data.previous} />
            )}
            {!query.isFetching && data?.map && (
              <Suspense fallback={<Text role="status">Loading offline map...</Text>}>
                <OfflineMap
                  key={tab}
                  data={data.map}
                  title={tab === "visitors" ? "Visitor heatmap" : "Order heatmap"}
                />
              </Suspense>
            )}
          </>
        )}
      </div>
    </div>
  )
}
