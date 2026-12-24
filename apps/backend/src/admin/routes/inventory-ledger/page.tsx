import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ClockSolid } from "@medusajs/icons"
import { Alert, Button, Checkbox, Container, Heading, Input, Label, Select, Text } from "@medusajs/ui"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { MovementTable } from "../../components/inventory/movement-table"
import { listMovements } from "../../lib/inventory-api"

const PAGE = 50
const ALL = "__all"
const REASONS: [string, string][] = [
  ["stock_removed", "Stock removed"],
  ["converted_to_product", "Bulk made into finished units"],
  ["unit_conversion", "Converted to half-grams"],
  ["restock_import", "Restock file"],
  ["restock_rollback", "Restock file undone"],
  ["staff_edit", "Staff edit"],
  ["order_reserved", "Order placed (reserved)"],
  ["order_fulfilled", "Order fulfilled"],
  ["fulfillment_canceled", "Fulfilment canceled"],
  ["order_canceled", "Order canceled"],
  ["reservation_released", "Reservation released"],
  ["return_restock", "Return received"],
  ["unattributed", "Changed outside the admin"],
]

const StockHistoryPage = () => {
  const [search, setSearch] = useState("")
  const [q, setQ] = useState("")
  const [reason, setReason] = useState(ALL)
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [showStart, setShowStart] = useState(false)
  const [offset, setOffset] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setOffset(0), [q, reason, from, to, showStart])

  const params = {
    q: q || undefined,
    reason: reason === ALL ? undefined : reason,
    from: from || undefined,
    to: to ? `${to}T23:59:59` : undefined,
    hide_baseline: !showStart,
    offset,
    limit: PAGE,
  }
  const { data, error, isLoading, isFetching } = useQuery({
    queryKey: ["stock-movements", params],
    queryFn: () => listMovements(params),
    placeholderData: keepPreviousData,
  })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (!isFetching && data?.movements.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, data?.movements.length, data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [data?.movements.length, data?.count, offset, isFetching])

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <Heading level="h1">Stock history</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Every change to stock at every location: orders, shipments, returns, staff edits and restock files, with the
          number before and after. Rows are never edited or deleted. History starts the day this page was first set up.
        </Text>
      </Container>
      {error && <Alert variant="error">{(error as Error).message}</Alert>}
      <Container className="divide-y p-0">
        <div className="flex flex-wrap items-end gap-3 px-6 py-4">
          <div className="w-full sm:w-64">
            <Label htmlFor="sh-search" size="small">Product or SKU</Label>
            <Input id="sh-search" type="search" size="small" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="w-52">
            <Label size="small">What happened</Label>
            <Select size="small" value={reason} onValueChange={setReason}>
              <Select.Trigger aria-label="What happened">
                <Select.Value placeholder="Everything" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value={ALL}>Everything</Select.Item>
                {REASONS.map(([value, label]) => (
                  <Select.Item key={value} value={value}>{label}</Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
          <div>
            <Label htmlFor="sh-from" size="small">From</Label>
            <Input id="sh-from" type="date" size="small" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="sh-to" size="small">To</Label>
            <Input id="sh-to" type="date" size="small" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="flex items-center gap-2 pb-1">
            <Checkbox id="sh-start" checked={showStart} onCheckedChange={(v) => setShowStart(v === true)} />
            <Label htmlFor="sh-start" size="small">Show starting points</Label>
          </div>
          {isFetching && <Text size="xsmall" className="pb-2 text-ui-fg-subtle">Updating...</Text>}
        </div>
        {data && data.movements.length > 0 && <MovementTable rows={data.movements} showItem />}
        {isLoading && <div className="px-6 py-6"><Text size="small" className="text-ui-fg-subtle">Loading...</Text></div>}
        {data && data.movements.length === 0 && (
          <div className="px-6 py-6">
            <Text size="small" className="text-ui-fg-subtle">No stock changes match. Changes appear here seconds after they happen.</Text>
          </div>
        )}
        {data && data.count > PAGE && (
          <div className="flex items-center justify-between px-6 py-3">
            <Text size="small" className="text-ui-fg-subtle">
              {offset + 1}-{Math.min(offset + PAGE, data.count)} of {data.count}
            </Text>
            <div className="flex gap-2">
              <Button size="small" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
              <Button size="small" variant="secondary" disabled={offset + PAGE >= data.count} onClick={() => setOffset(offset + PAGE)}>Next</Button>
            </div>
          </div>
        )}
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Stock history",
  icon: ClockSolid,
  nested: "/products",
  rank: 5,
})

export default StockHistoryPage
