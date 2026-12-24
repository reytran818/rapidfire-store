import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { formatStock } from "../../../lib/inventory/weight"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ArrowDownTray, ArrowPath, CogSixTooth, ShoppingCart } from "@medusajs/icons"
import { Alert, Badge, Button, Container, Heading, Input, Select, Table, Text, toast } from "@medusajs/ui"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useEffect, useMemo, useState } from "react"
import { BriefPanel } from "./components/brief-panel"
import { ItemDrawer } from "./components/item-drawer"
import { KpiTiles } from "./components/kpi-tiles"
import { SettingsDrawer } from "./components/settings-drawer"
import {
  CONFIDENCE_COLOR,
  downloadBuyingList,
  type ForecastItem,
  formatCover,
  formatDateTime,
  formatWeekly,
  listForecast,
  rebuildForecast,
} from "./forecast-api"

const VIEWS: { id: string; label: string }[] = [
  { id: "needs_reorder", label: "Reorder now" },
  { id: "stockout_risk", label: "Stock-out risk" },
  { id: "low_cover", label: "Low cover" },
  { id: "trending", label: "Trending" },
  { id: "slow_movers", label: "Slow movers" },
  { id: "dead_stock", label: "Dead stock" },
  { id: "lost_demand", label: "Lost demand" },
  { id: "new", label: "New" },
  { id: "all", label: "All" },
]

const ALL = "__all"
const PAGE = 50

type SortKey = "priority" | "title" | "available" | "rate" | "cover" | "qty" | "confidence" | "brand"

// Same defaults as the API (src/lib/forecasting/filters.ts).
const DEFAULT_ORDER: Record<SortKey, "asc" | "desc"> = {
  priority: "asc",
  title: "asc",
  available: "asc",
  rate: "desc",
  cover: "asc",
  qty: "desc",
  confidence: "desc",
  brand: "asc",
}

const COLUMNS: { key: SortKey | null; label: string; className?: string }[] = [
  { key: "title", label: "Product and reason" },
  { key: "available", label: "Available", className: "text-right" },
  { key: "rate", label: "Per week", className: "text-right" },
  { key: "cover", label: "Days left", className: "text-right" },
  { key: null, label: "Lead", className: "text-right" },
  { key: "qty", label: "Suggested", className: "text-right" },
  { key: null, label: "Order qty" },
  { key: "confidence", label: "Confidence" },
]

function readQuantities(runId: string): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(`rf-buying-qty:${runId}`)
    return raw ? (JSON.parse(raw) as Record<string, number>) : {}
  } catch {
    return {}
  }
}

function writeQuantities(runId: string, value: Record<string, number>) {
  try {
    window.localStorage.setItem(`rf-buying-qty:${runId}`, JSON.stringify(value))
  } catch {
    // Private mode: edits live for this page view only.
  }
}

const BuyingPage = () => {
  const [view, setView] = useState("needs_reorder")
  const [brand, setBrand] = useState(ALL)
  const [category, setCategory] = useState(ALL)
  const [confidence, setConfidence] = useState(ALL)
  const [search, setSearch] = useState("")
  const [q, setQ] = useState("")
  const [sort, setSort] = useState<SortKey>("priority")
  const [order, setOrder] = useState<"asc" | "desc" | undefined>(undefined)
  const [offset, setOffset] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [selected, setSelected] = useState<ForecastItem | null>(null)
  const [rebuilding, setRebuilding] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [quantities, setQuantities] = useState<Record<string, number>>({})

  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setOffset(0), [view, brand, category, confidence, q, sort, order])

  const params = {
    view,
    brand: brand === ALL ? undefined : brand,
    category: category === ALL ? undefined : category,
    confidence: confidence === ALL ? undefined : confidence,
    q: q || undefined,
    sort,
    order,
    offset,
    limit: PAGE,
  }
  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["forecast-list", params],
    queryFn: () => listForecast(params),
    placeholderData: keepPreviousData,
  })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (!isFetching && data?.items.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, data?.items.length, data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [data?.items.length, data?.count, offset, isFetching])

  const runId = data?.run.id
  useEffect(() => {
    if (runId) setQuantities(readQuantities(runId))
  }, [runId])

  const setQuantity = (item: ForecastItem, raw: string) => {
    if (!runId) return
    const next = { ...quantities }
    const n = item.unit_label === "g" ? Math.floor(Number(raw) * 2) / 2 : Math.floor(Number(raw))
    if (raw === "" || !Number.isFinite(n) || n < 0 || n === (item.needs_reorder ? item.suggested_qty : 0)) {
      delete next[item.inventory_item_id]
    } else {
      next[item.inventory_item_id] = n
    }
    setQuantities(next)
    writeQuantities(runId, next)
  }

  const qtyFor = (item: ForecastItem) => quantities[item.inventory_item_id] ?? (item.needs_reorder ? item.suggested_qty : 0)

  const effectiveOrder = order ?? DEFAULT_ORDER[sort]
  const toggleSort = (key: SortKey) => {
    if (sort === key) setOrder(effectiveOrder === "asc" ? "desc" : "asc")
    else {
      setSort(key)
      setOrder(undefined)
    }
  }

  const rebuild = async () => {
    setRebuilding(true)
    try {
      await rebuildForecast()
      toast.success("Forecast rebuilt")
      await refetch()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRebuilding(false)
    }
  }

  const exportCsv = async () => {
    setExporting(true)
    try {
      await downloadBuyingList(quantities)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  const summary = data?.summary
  const edited = Object.keys(quantities).length
  const lowOnly = useMemo(
    () => (summary ? summary.confidence.medium + summary.confidence.high === 0 : false),
    [summary]
  )

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <div>
          <Heading level="h1">Buying</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            What to order, when and how much, from paid sales and warehouse stock.
            {data && ` Forecast of ${formatDateTime(data.run.built_at)} (${data.run.trigger}).`}
          </Text>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="small" variant="secondary" onClick={() => setSettingsOpen(true)}>
            <CogSixTooth /> Settings
          </Button>
          <Button size="small" variant="secondary" onClick={rebuild} isLoading={rebuilding}>
            <ArrowPath /> Rebuild now
          </Button>
          <Button size="small" onClick={exportCsv} isLoading={exporting} disabled={!data}>
            <ArrowDownTray /> Buying list CSV{edited ? ` (${edited} edited)` : ""}
          </Button>
        </div>
      </Container>

      {error && (
        <Alert variant="error">{(error as Error).message}</Alert>
      )}

      {summary && (
        <>
          <KpiTiles summary={summary} onView={setView} />
          <Alert variant={lowOnly ? "warning" : "info"}>
            {`Built from ${summary.history.paid_orders} paid orders over ${summary.history.days} days. Confidence: ${summary.confidence.high} high, ${summary.confidence.medium} medium, ${summary.confidence.low} low. `}
            {lowOnly
              ? "Every number is low confidence: treat quantities as rough starting points and check them before ordering. They firm up as sales history grows."
              : "Low-confidence rows use conservative rules; check them before ordering."}
          </Alert>
        </>
      )}

      <Container className="divide-y p-0">
        <div className="flex flex-col gap-3 px-6 py-4">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Forecast views">
            {VIEWS.map((v) => (
              <Button
                key={v.id}
                role="tab"
                aria-selected={view === v.id}
                size="small"
                variant={view === v.id ? "primary" : "transparent"}
                onClick={() => setView(v.id)}
              >
                {v.label}
                {data && <span className="ml-1 tabular-nums opacity-70">{data.views[v.id] ?? 0}</span>}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-64">
              <Input
                type="search"
                size="small"
                placeholder="Search product, SKU or brand"
                aria-label="Search product, SKU or brand"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="w-44">
              <Select size="small" value={brand} onValueChange={setBrand}>
                <Select.Trigger aria-label="Brand">
                  <Select.Value placeholder="All brands" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={ALL}>All brands</Select.Item>
                  {data?.facets.brands.map((b) => (
                    <Select.Item key={b.slug} value={b.slug}>
                      {b.name} ({b.count})
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>
            <div className="w-44">
              <Select size="small" value={category} onValueChange={setCategory}>
                <Select.Trigger aria-label="Category">
                  <Select.Value placeholder="All categories" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={ALL}>All categories</Select.Item>
                  {data?.facets.categories.map((c) => (
                    <Select.Item key={c.id} value={c.id}>
                      {c.name} ({c.count})
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>
            <div className="w-40">
              <Select size="small" value={confidence} onValueChange={setConfidence}>
                <Select.Trigger aria-label="Confidence">
                  <Select.Value placeholder="Any confidence" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={ALL}>Any confidence</Select.Item>
                  <Select.Item value="high">High</Select.Item>
                  <Select.Item value="medium">Medium</Select.Item>
                  <Select.Item value="low">Low</Select.Item>
                </Select.Content>
              </Select>
            </div>
            {isFetching && (
              <Text size="xsmall" className="text-ui-fg-muted">
                Updating...
              </Text>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <Table>
            <Table.Header>
              <Table.Row>
                {COLUMNS.map((col) => (
                  <Table.HeaderCell
                    key={col.label}
                    className={`whitespace-nowrap ${col.className ?? ""}`}
                    aria-sort={col.key && sort === col.key ? (effectiveOrder === "asc" ? "ascending" : "descending") : undefined}
                  >
                    {col.key ? (
                      <button type="button" className="hover:text-ui-fg-base" onClick={() => toggleSort(col.key as SortKey)}>
                        {col.label}
                        {sort === col.key ? (order === "desc" ? " ↓" : order === "asc" ? " ↑" : " ↕") : ""}
                      </button>
                    ) : (
                      col.label
                    )}
                  </Table.HeaderCell>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {(data?.items ?? []).map((item) => {
                const qty = qtyFor(item)
                const changed = quantities[item.inventory_item_id] !== undefined
                return (
                  <Table.Row key={item.inventory_item_id} className="align-top">
                    <Table.Cell className="min-w-[300px] max-w-[520px] whitespace-normal py-3">
                      <button type="button" className="text-left" onClick={() => setSelected(item)}>
                        <Text size="small" weight="plus" className="hover:underline">
                          {item.product_title}
                        </Text>
                        <Text size="xsmall" className="text-ui-fg-muted">
                          {[item.item_title !== item.product_title ? item.item_title : null, item.brand ?? "No brand", item.unit_label]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      </button>
                      <Text size="small" className="mt-1 text-ui-fg-subtle">
                        {item.reason}
                      </Text>
                      {(item.flags.includes("slow_mover") || item.flags.includes("dead_stock")) && <div className="mt-2">
                        <Text size="xsmall">{item.unit_label === "g" ? formatStock(item.available * 2, "half_gram") : `${item.available} units`} available; {item.days_since_last_sale === null ? `no sale in ${item.history_days} days of history` : `last sale ${item.days_since_last_sale} days ago`}. Stock age per batch is not recorded.</Text>
                        <a className="txt-compact-small underline" href={`/app/products/${item.product_id}?stock_action=remove&stock_item=${encodeURIComponent(item.inventory_item_id)}#stock-history`}>Remove stock</a>
                      </div>}
                      {!!data?.waiting?.by_product?.[item.product_id] && <Text size="xsmall" className="text-ui-fg-subtle">{data.waiting.by_product[item.product_id]} waiting for a back-in-stock email (this product, all sizes)</Text>}
                      {!!item.removed_quantity && <Text size="xsmall">Removed (not sales): {item.removed_quantity} {item.unit_label}</Text>}
                    </Table.Cell>
                    <Table.Cell className="text-right tabular-nums">{item.unit_label === "g" ? formatStock(item.available * 2, "half_gram") : item.available}</Table.Cell>
                    <Table.Cell className="text-right tabular-nums">{formatWeekly(item.weekly_rate)}{item.unit_label === "g" ? " g/week" : ""}</Table.Cell>
                    <Table.Cell className="text-right tabular-nums">{formatCover(item.days_of_cover)}</Table.Cell>
                    <Table.Cell className="text-right tabular-nums">{item.lead_time_days} d</Table.Cell>
                    <Table.Cell className="text-right tabular-nums">{item.suggested_qty || "-"}</Table.Cell>
                    <Table.Cell>
                      <Input
                        size="small"
                        type="number"
                        min={0}
                        step={item.unit_label === "g" ? 0.5 : 1}
                        aria-label={`Order quantity for ${item.product_title} (${item.unit_label})`}
                        value={String(qty)}
                        onChange={(e) => setQuantity(item, e.target.value)}
                        className={`w-20 ${changed ? "ring-1 ring-ui-border-interactive rounded-md" : ""}`}
                      />
                    </Table.Cell>
                    <Table.Cell>
                      <Badge size="2xsmall" color={CONFIDENCE_COLOR[item.confidence]}>
                        {item.confidence}
                      </Badge>
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table>
        </div>
        {!isLoading && data && data.items.length === 0 && (
          <div className="px-6 py-6">
            <Text size="small" className="text-ui-fg-subtle">
              {view === "needs_reorder" ? "Nothing needs reordering right now." : "No items in this view."}
            </Text>
          </div>
        )}
        {isLoading && (
          <div className="px-6 py-6">
            <Text size="small" className="text-ui-fg-subtle">
              Loading the forecast (the first one is built on the spot)...
            </Text>
          </div>
        )}
        {data && data.count > PAGE && (
          <div className="flex items-center justify-between px-6 py-3">
            <Text size="small" className="text-ui-fg-subtle">
              {offset + 1}-{Math.min(offset + PAGE, data.count)} of {data.count}
            </Text>
            <div className="flex gap-2">
              <Button size="small" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                Previous
              </Button>
              <Button size="small" variant="secondary" disabled={offset + PAGE >= data.count} onClick={() => setOffset(offset + PAGE)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </Container>

      <BriefPanel />

      <SettingsDrawer
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        brands={data?.facets.brands ?? []}
        onSaved={() => refetch()}
      />
      <ItemDrawer item={selected} onClose={() => setSelected(null)} />
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Buying",
  icon: ShoppingCart,
  nested: "/products",
  rank: 6,
})

export default BuyingPage
