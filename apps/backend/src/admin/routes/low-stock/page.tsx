import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { formatStock } from "../../../lib/inventory/weight"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ExclamationCircle } from "@medusajs/icons"
import { Alert, Badge, Button, Container, Heading, Input, Label, Table, Text, toast } from "@medusajs/ui"
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { catalogHealth, catalogHealthHistory, digestInfo, listLowStock, request, saveDefaultThreshold, sendDigest, setThreshold, type HealthFlag, type StockRow } from "../../lib/inventory-api"

const PAGE = 50
const FILTERS: { id: string; label: string }[] = [
  { id: "attention", label: "Low or out" },
  { id: "out", label: "Out of stock" },
  { id: "low", label: "Running low" },
  { id: "no_stock_level", label: "No stock level" },
  { id: "all", label: "All items" },
]
const HEALTH_LABEL: Record<HealthFlag, string> = {
  no_thumbnail: "No photo",
  image_missing_alt: "Photo without alt text (add it in Photo descriptions on the product page)",
  no_sizes: "No sizes",
  size_missing_price: "A size has no price",
  size_no_stock: "A size is out of stock",
  size_no_stock_level: "A size has no stock level",
  size_pool_short: "Shared stock too small for a size",
  no_brand: "No brand",
  no_category: "No category",
  lab_not_certificate_backed: "Lab data not backed by a certificate",
  effects_ai_suggested: "Feelings are AI-suggested",
  not_in_sales_channel: "Not in the store's sales channel",
  no_description: "No description",
}

const HEALTH_PAGE = 50

// Last weeks' totals, written every Monday by the weekly job (counts only). A falling number is better.
const CatalogHealthHistory = () => {
  const { data } = useQuery({ queryKey: ["catalog-health-history"], queryFn: () => catalogHealthHistory(8) })
  if (!data) return null
  if (data.snapshots.length === 0) {
    return <div className="px-6 py-3"><Text size="small" className="text-ui-fg-subtle">Weekly history starts after the first Monday run.</Text></div>
  }
  return (
    <div className="px-6 py-3">
      <Heading level="h3">Week by week</Heading>
      <table className="mt-2 w-full text-left text-sm">
        <caption className="sr-only">Published products needing attention, by week</caption>
        <thead>
          <tr><th className="py-1 pr-4">Week of</th><th className="py-1 pr-4">Published needing attention</th><th className="py-1 pr-4">Change</th><th className="py-1">Drafts needing attention</th></tr>
        </thead>
        <tbody>
          {data.snapshots.map((row) => (
            <tr key={row.week_key} className="border-t">
              <td className="py-1 pr-4">{row.week_key}</td>
              <td className="py-1 pr-4">{row.published_with_issues} of {row.published_checked}</td>
              <td className="py-1 pr-4">{row.change === null ? "-" : row.change.published_with_issues === 0 ? "no change" : row.change.published_with_issues < 0 ? `${-row.change.published_with_issues} fewer` : `${row.change.published_with_issues} more`}</td>
              <td className="py-1">{row.draft_with_issues} of {row.draft_checked}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const CatalogHealthSection = () => {
  const [flag, setFlag] = useState<HealthFlag | "">("")
  const [status, setStatus] = useState<"published" | "draft">("published")
  const [offset, setOffset] = useState(0)
  // Changing the filter starts again from the first page, so no page is ever cut short.
  const pick = (next: HealthFlag | "") => {
    setFlag(next)
    setOffset(0)
  }
  const { data, error, isLoading } = useQuery({
    queryKey: ["catalog-health", status, flag, offset],
    queryFn: () => catalogHealth({ status, flag: flag || undefined, limit: HEALTH_PAGE, offset }),
    placeholderData: keepPreviousData,
  })
  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Catalog health</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          What is missing from {status === "draft" ? "draft products (is each one ready to publish?)" : "published products"}: photos, alt text, description, prices, stock, brand, category, sales channel and certificate-backed lab data.
          {data
            ? ` ${data.counts.published} published, ${data.counts.draft} draft. ${data.with_issues} of ${data.checked} ${status} products need attention.`
            : ""}
        </Text>
      </div>
      {error && <div className="px-6 py-3"><Alert variant="error">{(error as Error).message}</Alert></div>}
      {isLoading && <div className="px-6 py-3"><Text size="small" className="text-ui-fg-subtle">Loading...</Text></div>}
      <CatalogHealthHistory />
      {data && (
        <>
          <div className="flex flex-wrap gap-2 px-6 pt-3">
            <Button size="small" variant={status === "published" ? "primary" : "secondary"} onClick={() => { setStatus("published"); setOffset(0) }}>Published</Button>
            <Button size="small" variant={status === "draft" ? "primary" : "secondary"} onClick={() => { setStatus("draft"); setOffset(0) }}>Drafts (ready to publish?)</Button>
          </div>
          <div className="flex flex-wrap gap-2 px-6 py-3">
            <Button size="small" variant={flag === "" ? "primary" : "transparent"} onClick={() => pick("")}>All issues</Button>
            {(Object.keys(HEALTH_LABEL) as HealthFlag[]).map((f) => (
              <Button key={f} size="small" variant={flag === f ? "primary" : "transparent"} onClick={() => pick(f)}>
                {HEALTH_LABEL[f]} ({data.summary[f]})
              </Button>
            ))}
          </div>
          {data.items.length === 0 ? (
            <div className="px-6 py-4"><Text size="small" className="text-ui-fg-subtle">Nothing to fix here.</Text></div>
          ) : (
            <ul className="flex flex-col divide-y">
              {data.items.map((item) => (
                <li key={item.product_id} className="flex flex-wrap items-center justify-between gap-2 px-6 py-2">
                  <a className="text-ui-fg-base underline" href={`/app/products/${item.product_id}`}>{item.title}</a>
                  <div className="flex flex-wrap gap-1">
                    {item.flags.map((f) => (
                      <Badge key={f} size="2xsmall" color="orange">{HEALTH_LABEL[f]}</Badge>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data.count > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-3">
              <Text size="small" className="text-ui-fg-subtle">
                Showing {data.offset + 1}-{Math.min(data.offset + data.items.length, data.count)} of {data.count}.
              </Text>
              <div className="flex gap-2">
                <Button size="small" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - HEALTH_PAGE))}>Previous</Button>
                <Button size="small" variant="secondary" disabled={offset + HEALTH_PAGE >= data.count} onClick={() => setOffset(offset + HEALTH_PAGE)}>Next</Button>
              </div>
            </div>
          )}
        </>
      )}
    </Container>
  )
}

const SOURCE: Record<StockRow["threshold_source"], string> = { variant: "variant override", product: "product fallback", default: "store default" }

const ThresholdCell = ({ row, onSaved }: { row: StockRow; onSaved: () => void }) => {
  const fallback = row.product_threshold == null ? "" : String(row.product_threshold)
  const [value, setValue] = useState(fallback)
  const [busy, setBusy] = useState(false)
  useEffect(() => setValue(fallback), [fallback])
  const save = async (clear: boolean) => {
    if (!row.product_id) return
    const n = clear ? null : Number(value)
    if (!clear && (!value.trim() || !Number.isFinite(n) || (n as number) < 0 || !Number.isInteger((n as number) * (row.unit === "g" ? 2 : 1)))) return toast.error(row.unit === "g" ? "Enter 0 or more in 0.5 g steps." : "Enter a whole number, 0 or more.")
    setBusy(true)
    try {
      await setThreshold({ product_id: row.product_id }, n)
      toast.success(`Product fallback ${clear ? "cleared" : "saved"}.${row.threshold_source === "variant" ? " Variant overrides still apply." : clear ? " Store default applies." : ""}`)
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <Text size="small">Effective alert level: {row.threshold} {row.unit} ({SOURCE[row.threshold_source]})</Text>
      {row.threshold_source === "variant" && <Text size="xsmall" className="text-ui-fg-subtle">Variant overrides still apply when the product fallback changes.</Text>}
      <Text size="xsmall" className="text-ui-fg-subtle">Product fallback ({row.unit})</Text>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          size="small"
          type="number"
          min={0}
          className="w-20"
          step={row.unit === "g" ? 0.5 : 1}
          aria-label={`Product fallback for ${row.label} (${row.unit})`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button size="small" variant="secondary" isLoading={busy} disabled={busy || !value.trim() || value === fallback} onClick={() => save(false)}>
          Save
        </Button>
        {row.product_threshold != null && (
          <Button size="small" variant="transparent" isLoading={busy} onClick={() => save(true)}>
            Clear fallback
          </Button>
        )}
      </div>
    </div>
  )
}

const LowStockPage = () => {
  const queryClient = useQueryClient()
  const [filter, setFilter] = useState("attention")
  const [search, setSearch] = useState("")
  const [q, setQ] = useState("")
  const [offset, setOffset] = useState(0)
  const [defaultValue, setDefaultValue] = useState("")
  const [savingDefault, setSavingDefault] = useState(false)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setOffset(0), [filter, q])

  const params = { state: filter, q: q || undefined, offset, limit: PAGE }
  const { data, error, isLoading, isFetching } = useQuery({
    queryKey: ["low-stock", params],
    queryFn: () => listLowStock(params),
    placeholderData: keepPreviousData,
  })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (!isFetching && data?.items.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, data?.items.length, data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [data?.items.length, data?.count, offset, isFetching])

  // Shoppers waiting for a back-in-stock email, per product on this page (counts only).
  const productIds = [...new Set((data?.items ?? []).map((r) => r.product_id).filter(Boolean))] as string[]
  const waiting = useQuery({
    queryKey: ["low-stock-waiting", productIds],
    queryFn: () => request<{ counts: Record<string, number> }>(`/admin/stock-alerts?product_ids=${encodeURIComponent(productIds.join(","))}`),
    enabled: productIds.length > 0,
  })
  const digest = useQuery({ queryKey: ["low-stock-digest"], queryFn: digestInfo })
  useEffect(() => {
    if (data) setDefaultValue((current) => (current === "" ? String(data.default_threshold) : current))
  }, [data])
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["low-stock"] })

  const saveDefault = async () => {
    const n = Math.floor(Number(defaultValue))
    if (!Number.isFinite(n) || n < 0) return toast.error("Enter a whole number, 0 or more.")
    setSavingDefault(true)
    try {
      await saveDefaultThreshold(n)
      toast.success("Store default saved")
      refresh()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSavingDefault(false)
    }
  }

  const send = async () => {
    setSending(true)
    try {
      const r = await sendDigest()
      toast.success(
        r.status === "sent"
          ? `Digest sent to ${r.sent} recipient(s)${r.skipped ? ` (${r.skipped} already got today's)` : ""}`
          : r.status === "nothing_low"
            ? "Nothing is low, so nothing was sent"
            : r.status === "no_recipients"
              ? "No staff email addresses are set (STAFF_ALERT_EMAILS)"
              : `Not sent: ${r.status}`
      )
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <div>
          <Heading level="h1">Low stock</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Items at or below their alert level, counting what is available (in stock minus reserved by open orders). A published product with no stock level at the warehouse is listed as "No stock level": its stock is unknown, not zero. Shared
            flower stock is shown in grams, with pounds from 448 g. Pack pools keep their own units.
          </Text>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label htmlFor="ls-default" size="small">Store default alert level (g for flower, units for packs)</Label>
            <div className="flex gap-2">
              <Input id="ls-default" size="small" type="number" min={0} className="w-24" value={defaultValue} onChange={(e) => setDefaultValue(e.target.value)} />
              <Button size="small" variant="secondary" isLoading={savingDefault} onClick={saveDefault} disabled={!data || defaultValue === String(data.default_threshold)}>
                Save
              </Button>
            </div>
          </div>
        </div>
      </Container>

      {error && <Alert variant="error">{(error as Error).message}</Alert>}
      {data && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          {[
            { id: "out", label: "Out of stock", value: data.counts.out },
            { id: "low", label: "Running low", value: data.counts.low },
            { id: "no_stock_level", label: "No stock level", value: data.counts.no_stock_level },
            { id: "all", label: "Fine", value: data.counts.ok },
          ].map((t) => (
            <Container key={t.id} className="p-0">
              <button type="button" onClick={() => setFilter(t.id)} className="flex w-full flex-col gap-y-1 rounded-lg px-5 py-4 text-left hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus outline-none">
                <Text size="small" className="text-ui-fg-subtle">{t.label}</Text>
                <span className="text-ui-fg-base text-2xl font-semibold tabular-nums">{t.value}</span>
              </button>
            </Container>
          ))}
        </div>
      )}

      <Container className="px-6 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Text size="small" className="text-ui-fg-subtle">
            Daily email digest:{" "}
            {digest.data
              ? digest.data.enabled
                ? `on, to ${digest.data.recipients} address(es) (STAFF_ALERT_EMAILS), from 08:00 Los Angeles time, once a day, only when something is low. Today: ${digest.data.out} out (${digest.data.newly_out} newly), ${digest.data.low} low, ${digest.data.no_stock_level} with no stock level.`
                : "off (switch it on under Shop settings, Staff alerts)."
              : "loading..."}
          </Text>
          <Button size="small" variant="secondary" isLoading={sending} onClick={send} disabled={!digest.data?.enabled}>
            Send today's digest now
          </Button>
        </div>
      </Container>

      <Container className="divide-y p-0">
        <div className="flex flex-wrap items-center gap-3 px-6 py-4">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Stock filter">
            {FILTERS.map((f) => (
              <Button key={f.id} role="tab" aria-selected={filter === f.id} size="small" variant={filter === f.id ? "primary" : "transparent"} onClick={() => setFilter(f.id)}>
                {f.label}
              </Button>
            ))}
          </div>
          <div className="w-full sm:w-64">
            <Input type="search" size="small" placeholder="Search product or SKU" aria-label="Search product or SKU" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {isFetching && <Text size="xsmall" className="text-ui-fg-subtle">Updating...</Text>}
        </div>
        <div role="region" aria-label="Table, scrollable" tabIndex={0} className="overflow-x-auto">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Item</Table.HeaderCell>
                <Table.HeaderCell className="text-right">In stock</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Reserved</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Available</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Waiting for an email</Table.HeaderCell>
                <Table.HeaderCell>Effective alert level and product fallback</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {(data?.items ?? []).map((r) => (
                <Table.Row key={r.inventory_item_id} className="align-top">
                  <Table.Cell className="min-w-[260px] whitespace-normal">
                    {r.product_id ? (
                      <a className="text-ui-fg-base underline" href={`/app/products/${r.product_id}`}>{r.label}</a>
                    ) : (
                      r.label
                    )}
                    <Text size="xsmall" className="text-ui-fg-subtle">{r.sku}{r.unit === "g" ? " · grams" : r.is_pool ? " · counted in smallest size" : ""}</Text>
                  </Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{r.state === "no_stock_level" ? "None" : r.unit === "g" ? formatStock(r.stocked * 2, "half_gram") : r.stocked}</Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{r.state === "no_stock_level" ? "None" : r.unit === "g" ? formatStock(r.reserved * 2, "half_gram") : r.reserved}</Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{r.state === "no_stock_level" ? "None" : r.unit === "g" ? formatStock(r.available * 2, "half_gram") : r.available}</Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={r.state === "out" ? "red" : r.state === "low" || r.state === "no_stock_level" ? "orange" : "green"}>
                      {r.state === "out" ? "Out" : r.state === "low" ? "Low" : r.state === "no_stock_level" ? "No stock level" : "OK"}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{r.product_id && waiting.data ? (waiting.data.counts[r.product_id] ?? 0) : "-"}</Table.Cell>
                  <Table.Cell className="whitespace-normal">
                    <ThresholdCell row={r} onSaved={refresh} />
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
        {isLoading && <div className="px-6 py-6"><Text size="small" className="text-ui-fg-subtle">Loading...</Text></div>}
        {data && data.items.length === 0 && (
          <div className="px-6 py-6"><Text size="small" className="text-ui-fg-subtle">Nothing here. Everything is above its alert level.</Text></div>
        )}
        {data && data.count > PAGE && (
          <div className="flex items-center justify-between px-6 py-3">
            <Text size="small" className="text-ui-fg-subtle">{offset + 1}-{Math.min(offset + PAGE, data.count)} of {data.count}</Text>
            <div className="flex gap-2">
              <Button size="small" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
              <Button size="small" variant="secondary" disabled={offset + PAGE >= data.count} onClick={() => setOffset(offset + PAGE)}>Next</Button>
            </div>
          </div>
        )}
      </Container>
      <CatalogHealthSection />
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Low stock",
  icon: ExclamationCircle,
  nested: "/products",
  rank: 3,
})

export default LowStockPage
