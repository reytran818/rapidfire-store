import { formatStock } from "../../../lib/inventory/weight"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Alert, Button, Checkbox, Container, Heading, Input, Label, Table, Text, toast } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { RevenueChart } from "../../components/inventory/revenue-chart"
import { ProfitPanel } from "../../components/costs/profit-panel"
import { RevenueTiles, Tile } from "../../components/inventory/summary-parts"
import { type Basis, dateTime, download, getSales, money, qs } from "../../lib/inventory-api"

const daysAgo = (n: number) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
  const value = (type: string) => parts.find((p) => p.type === type)!.value
  const today = `${value("year")}-${value("month")}-${value("day")}`
  return new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)
}

const SalesReportPage = () => {
  const [from, setFrom] = useState(daysAgo(29))
  const [to, setTo] = useState(daysAgo(0))
  const [includeLegacy, setIncludeLegacy] = useState(true)
  const [excludeTesters, setExcludeTesters] = useState(true)
  const [basis, setBasis] = useState<Basis>("placed")
  const params = { from, to, include_legacy: includeLegacy, exclude_testers: excludeTesters, basis }
  const { data, error, isLoading, isFetching } = useQuery({ queryKey: ["sales-report", params], queryFn: () => getSales(params) })
  const queryClient = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)
  // Reads the order facts now, past the one-minute cache, for the end-of-day close.
  const refreshNow = async () => {
    setRefreshing(true)
    try {
      queryClient.setQueryData(["sales-report", params], await getSales({ ...params, fresh: "1" }))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRefreshing(false)
    }
  }
  const s = data?.summary

  const csv = (kind: "days" | "methods" | "orders") =>
    download(`/admin/reports/sales/csv${qs({ ...params, kind })}`, `sales-${kind}.csv`).catch((e) => toast.error((e as Error).message))
  const paymentsCsv = () =>
    download(`/admin/reports/payments.csv${qs(params)}`, "payments.csv").catch((e) => toast.error((e as Error).message))
  const split = s?.counted.split
  const unknownRefunds = s?.refunds.unknown_orders ?? 0

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <Heading level="h1">Sales report</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          {basis === "cash"
            ? "Cash basis: each payment is counted on the day it was captured and each refund on the day it was made (Los Angeles time), like a bank or Cash App statement."
            : "Revenue counts PAID orders that were not canceled, less refunds, by the day the order was placed (Los Angeles time)."}{" "}
          Orders imported from the previous app are included and shown separately. Prices include tax.
        </Text>
        <div className="mt-3 flex flex-wrap items-end gap-4">
          <div>
            <Label htmlFor="sr-from" size="small">From</Label>
            <Input id="sr-from" type="date" size="small" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="sr-to" size="small">To</Label>
            <Input id="sr-to" type="date" size="small" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="flex gap-1">
            {[["Today", 0], ["7 days", 6], ["30 days", 29], ["90 days", 89]].map(([label, n]) => (
              <Button key={label as string} size="small" variant="secondary" onClick={() => { setFrom(daysAgo(n as number)); setTo(daysAgo(0)) }}>{label}</Button>
            ))}
          </div>
          <div role="radiogroup" aria-label="Count money by" className="flex gap-1">
            {([["placed", "By order day"], ["cash", "Cash basis"]] as const).map(([value, label]) => (
              <Button key={value} size="small" role="radio" aria-checked={basis === value} variant={basis === value ? "primary" : "secondary"} onClick={() => setBasis(value)}>{label}</Button>
            ))}
          </div>
          <div className="flex items-center gap-2 pb-1">
            <Checkbox id="sr-legacy" checked={includeLegacy} onCheckedChange={(v) => setIncludeLegacy(v === true)} />
            <Label htmlFor="sr-legacy" size="small">Include imported orders</Label>
          </div>
          <div className="flex items-center gap-2 pb-1">
            <Checkbox id="sr-test" checked={excludeTesters} onCheckedChange={(v) => setExcludeTesters(v === true)} />
            <Label htmlFor="sr-test" size="small">Leave out tester accounts</Label>
          </div>
          {isFetching && <Text size="xsmall" className="pb-2 text-ui-fg-subtle">Updating...</Text>}
        </div>
      </Container>

      {error && <Alert variant="error">{(error as Error).message}</Alert>}
      {isLoading && <Text size="small" className="px-1 text-ui-fg-subtle">Loading...</Text>}

      {s && data && (
        <>
          <RevenueTiles s={s} />
          {basis === "placed" ? <ProfitPanel params={params} /> : (
            <Text size="small" className="px-1 text-ui-fg-subtle">Profit is available by order day only. Switch to By order day to view profit.</Text>
          )}
          {s.counted.discount_cents !== undefined && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Tile label="Deal costs (all discounts)" value={money(s.counted.discount_cents)} detail="Promotions plus the crypto discount on paid orders. View product costs and profit under By order day." />
              <Tile label="Promotions" value={money(s.counted.promotion_discount_cents ?? 0)} detail="Line-item promotion adjustments (shipping promotions are not included)" />
              <Tile label="Crypto discount" value={money(s.counted.payment_discount_cents ?? 0)} detail="The payment-method discount line" />
            </div>
          )}
          <Container className="px-6 py-4">
            <Heading level="h2">Stock removed (separate from sales)</Heading>
            <Text size="small" className="text-ui-fg-subtle">Net of removal undos in this period. Never counted as demand or revenue.</Text>
            {(data.removals ?? []).length ? data.removals.map((r, i) => <Text key={`${r.inventory_item_id}-${i}`} size="small">{r.title ?? r.inventory_item_id}: {r.unit === "g" ? formatStock(r.display_quantity * 2, "half_gram") : `${r.display_quantity} units`} ({r.removal_reason?.replace(/_/g, " ")})</Text>) : <Text size="small">No stock removed in this period.</Text>}
          </Container>
          <Container className="px-6 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Heading level="h2">Revenue per day ({s.range.days} days)</Heading>
              <div className="flex flex-wrap gap-2">
                <Button size="small" variant="secondary" onClick={() => csv("days")}>Days CSV</Button>
                <Button size="small" variant="secondary" onClick={() => csv("methods")}>Payment methods CSV</Button>
                <Button size="small" variant="secondary" onClick={() => csv("orders")}>Orders CSV</Button>
                <Button size="small" variant="secondary" isLoading={refreshing} onClick={refreshNow}>Refresh now (skip the one-minute cache)</Button>
                <Button size="small" variant="secondary" onClick={paymentsCsv}>Payments CSV (for statements)</Button>
              </div>
            </div>
            <RevenueChart days={s.days} />
            <Text size="xsmall" className="mt-1 text-ui-fg-subtle">
              CSV files have no customer names, emails or addresses.
              {data.generated_at ? ` Figures as of ${dateTime(data.generated_at)} (they can lag up to a minute).` : ""}
            </Text>
          </Container>

          {unknownRefunds > 0 && (
            <Alert variant="warning">
              {unknownRefunds} imported order(s) have a refund recorded without an amount ({money(s.refunds.unknown_cents ?? 0)} refunded on them). Such a refund counts as the whole order when the record has a refund date, and otherwise as the refunds on file. Check them in the Orders CSV (refund_amount_unknown = yes).
            </Alert>
          )}

          {split && (
            <Container className="p-0">
              <div className="px-6 py-4">
                <Heading level="h2">Where the money comes from</Heading>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  Items and shipping after promotions. Tax is already inside those prices. Store credit and the crypto discount lower what was paid; the Cash App fee raised it.
                </Text>
              </div>
              <Table>
                <Table.Body>
                  <Table.Row><Table.Cell>Items</Table.Cell><Table.Cell className="text-right tabular-nums">{money(split.items_cents)}</Table.Cell></Table.Row>
                  <Table.Row><Table.Cell>Shipping</Table.Cell><Table.Cell className="text-right tabular-nums">{money(split.shipping_cents)}</Table.Cell></Table.Row>
                  <Table.Row><Table.Cell>Tax (included in the above)</Table.Cell><Table.Cell className="text-right tabular-nums">{money(split.tax_cents)}</Table.Cell></Table.Row>
                  <Table.Row><Table.Cell>Store credit used</Table.Cell><Table.Cell className="text-right tabular-nums">- {money(split.store_credit_cents)}</Table.Cell></Table.Row>
                  <Table.Row><Table.Cell>Crypto discount</Table.Cell><Table.Cell className="text-right tabular-nums">- {money(split.pm_discount_cents)}</Table.Cell></Table.Row>
                  <Table.Row><Table.Cell>Cash App fee</Table.Cell><Table.Cell className="text-right tabular-nums">+ {money(split.pm_fee_cents)}</Table.Cell></Table.Row>
                  <Table.Row><Table.Cell className="font-medium">Paid by customers (gross)</Table.Cell><Table.Cell className="text-right font-medium tabular-nums">{money(s.counted.gross_cents)}</Table.Cell></Table.Row>
                  <Table.Row><Table.Cell>Refunds</Table.Cell><Table.Cell className="text-right tabular-nums">- {money(s.counted.refunded_cents)}</Table.Cell></Table.Row>
                  <Table.Row><Table.Cell className="font-medium">Revenue (net)</Table.Cell><Table.Cell className="text-right font-medium tabular-nums">{money(s.counted.revenue_cents)}</Table.Cell></Table.Row>
                </Table.Body>
              </Table>
            </Container>
          )}

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <Container className="p-0">
              <div className="px-6 py-4"><Heading level="h2">By day</Heading></div>
              <div role="region" aria-label="Table, scrollable" tabIndex={0} className="max-h-96 overflow-y-auto">
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>Date</Table.HeaderCell>
                      <Table.HeaderCell className="text-right">Orders</Table.HeaderCell>
                      <Table.HeaderCell className="text-right">Revenue</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {[...s.days].reverse().map((d) => (
                      <Table.Row key={d.day}>
                        <Table.Cell>{d.day}</Table.Cell>
                        <Table.Cell className="text-right tabular-nums">{d.orders}</Table.Cell>
                        <Table.Cell className="text-right tabular-nums">{money(d.revenue_cents)}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </div>
            </Container>
            <div className="flex flex-col gap-3">
              <Container className="p-0">
                <div className="px-6 py-4"><Heading level="h2">Payment methods</Heading></div>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>Method</Table.HeaderCell>
                      <Table.HeaderCell className="text-right">Orders</Table.HeaderCell>
                      <Table.HeaderCell className="text-right">Revenue</Table.HeaderCell>
                      <Table.HeaderCell className="text-right">Share</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {s.methods.map((m) => (
                      <Table.Row key={m.method}>
                        <Table.Cell>{m.label}</Table.Cell>
                        <Table.Cell className="text-right tabular-nums">{m.orders}</Table.Cell>
                        <Table.Cell className="text-right tabular-nums">{money(m.revenue_cents)}</Table.Cell>
                        <Table.Cell className="text-right tabular-nums">{Math.round(m.share * 100)}%</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </Container>
              <Container className="p-0">
                <div className="px-6 py-4"><Heading level="h2">New and repeat customers, refunds, cancellations</Heading></div>
                <Table>
                  <Table.Body>
                    <Table.Row><Table.Cell>First orders / repeat orders</Table.Cell><Table.Cell className="text-right tabular-nums">{s.customers.new_orders} / {s.customers.repeat_orders}</Table.Cell></Table.Row>
                    <Table.Row><Table.Cell>Refunds recorded</Table.Cell><Table.Cell className="text-right tabular-nums">{s.refunds.orders} · {money(s.refunds.cents)}</Table.Cell></Table.Row>
                    <Table.Row><Table.Cell>Canceled after payment</Table.Cell><Table.Cell className="text-right tabular-nums">{s.canceled.after_payment.orders} · {money(s.canceled.after_payment.cents)}</Table.Cell></Table.Row>
                    {s.canceled.after_payment.refunded && s.canceled.after_payment.not_refunded && (
                      <>
                        <Table.Row><Table.Cell className="pl-6">of which fully refunded</Table.Cell><Table.Cell className="text-right tabular-nums">{s.canceled.after_payment.refunded.orders} · {money(s.canceled.after_payment.refunded.cents)}</Table.Cell></Table.Row>
                        {s.canceled.after_payment.partly_refunded && (
                          <Table.Row>
                            <Table.Cell className="pl-6">of which partly refunded</Table.Cell>
                            <Table.Cell className="text-right tabular-nums">
                              <div>{s.canceled.after_payment.partly_refunded.orders} · {money(s.canceled.after_payment.partly_refunded.cents)}</div>
                              <div className="txt-compact-xsmall text-ui-fg-subtle">{money(s.canceled.after_payment.partly_refunded.refunded_cents)} refunded</div>
                              <div className="txt-compact-xsmall">{money(s.canceled.after_payment.partly_refunded.not_refunded_cents)} still owed</div>
                            </Table.Cell>
                          </Table.Row>
                        )}
                        <Table.Row><Table.Cell className="pl-6">of which not refunded yet</Table.Cell><Table.Cell className="text-right tabular-nums">{s.canceled.after_payment.not_refunded.orders} · {money(s.canceled.after_payment.not_refunded.cents)}</Table.Cell></Table.Row>
                      </>
                    )}
                    {s.canceled.after_payment.not_refunded_cents !== undefined && (
                      <Table.Row><Table.Cell>Still owed on all canceled paid orders</Table.Cell><Table.Cell className="text-right tabular-nums">{money(s.canceled.after_payment.not_refunded_cents)}</Table.Cell></Table.Row>
                    )}
                    <Table.Row><Table.Cell>Canceled before payment</Table.Cell><Table.Cell className="text-right tabular-nums">{s.canceled.before_payment.orders} · {money(s.canceled.before_payment.cents)}</Table.Cell></Table.Row>
                    <Table.Row><Table.Cell>Imported (previous app) revenue in range</Table.Cell><Table.Cell className="text-right tabular-nums">{s.by_origin.imported.orders} · {money(s.by_origin.imported.cents)}</Table.Cell></Table.Row>
                  </Table.Body>
                </Table>
              </Container>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {[
              ["Top products", data.top_products],
              ["Top sizes", data.top_variants],
            ].map(([title, rows]) => (
              <Container key={title as string} className="p-0">
                <div className="px-6 py-4"><Heading level="h2">{title as string}</Heading></div>
                <Table>
                  <Table.Body>
                    {(rows as typeof data.top_products).map((r) => (
                      <Table.Row key={r.key}>
                        <Table.Cell className="whitespace-normal">{r.title}</Table.Cell>
                        <Table.Cell className="text-right tabular-nums">{r.units}</Table.Cell>
                        <Table.Cell className="text-right tabular-nums">{money(r.revenue_cents)}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
                {(rows as unknown[]).length === 0 && <div className="px-6 pb-6"><Text size="small" className="text-ui-fg-subtle">No paid orders in this range.</Text></div>}
              </Container>
            ))}
          </div>
          <Text size="xsmall" className="px-1 text-ui-fg-subtle">
            Top items show unit price x quantity before order-level discounts and shipping, so they can add up to more than revenue.
          </Text>
        </>
      )}
    </div>
  )
}

// No label: this page is reached from the Insights/Team landing page, Today and the page finder (the URL is unchanged).
export const config = defineRouteConfig({})

export default SalesReportPage
