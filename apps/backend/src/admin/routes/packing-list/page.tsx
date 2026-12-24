import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ListBullet } from "@medusajs/icons"
import { Alert, Badge, Button, Checkbox, Container, Heading, Table, Text, toast } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { buildPickList, dateTime, listPackable, type PickList } from "../../lib/inventory-api"

// Print: only the list (.rf-print-area) is shown; the admin chrome is hidden.
const PRINT_CSS = `
@media print {
  body * { visibility: hidden !important; }
  .rf-print-area, .rf-print-area * { visibility: visible !important; }
  .rf-print-area { position: absolute; left: 0; top: 0; width: 100%; padding: 0 12px; color: #000; background: #fff; }
  .rf-no-print { display: none !important; }
  .rf-print-area table { border-collapse: collapse; width: 100%; }
  .rf-print-area td, .rf-print-area th { border-bottom: 1px solid #999; padding: 3px 6px; text-align: left; font-size: 12px; }
  .rf-print-area table.rf-pick { table-layout: fixed; }
  .rf-print-area table.rf-pick th:nth-child(1) { width: 6%; } .rf-print-area table.rf-pick th:nth-child(2) { width: 32%; }
  .rf-print-area table.rf-pick th:nth-child(3) { width: 36%; } .rf-print-area table.rf-pick th:nth-child(4) { width: 18%; } .rf-print-area table.rf-pick th:nth-child(5) { width: 8%; }
  .rf-print-area td { overflow-wrap: anywhere; }
  .rf-print-area .rf-cat { break-inside: avoid; margin-bottom: 14px; }
  .rf-print-area .rf-order { break-inside: avoid; }
}
`

const PAGE = 50

const PackingListPage = () => {
  const [offset, setOffset] = useState(0)
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["packable-orders", offset],
    queryFn: () => listPackable(offset, PAGE),
  })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (data?.orders.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, data?.orders.length, data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [data?.orders.length, data?.count, offset])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [list, setList] = useState<PickList | null>(null)
  const [busy, setBusy] = useState(false)

  const orders = data?.orders ?? []
  const total = data?.count ?? 0
  const toggle = (id: string, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  const selectPaid = () => setSelected((cur) => new Set([...cur, ...orders.filter((o) => o.paid).map((o) => o.id)]))

  const build = async () => {
    setBusy(true)
    try {
      setList(await buildPickList([...selected]))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-y-3">
      <style>{PRINT_CSS}</style>
      <Container className="rf-no-print px-6 py-4">
        <Heading level="h1">Packing list</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Pick the orders to pack, build the list, and print it. Items are grouped by category and brand with quantities added
          up across orders, followed by one section per order. Cash App orders cannot be fulfilled until they are marked paid.
        </Text>
      </Container>

      {error && <Alert variant="error">{(error as Error).message}</Alert>}

      <Container className="rf-no-print divide-y p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <Text size="small">
            {isLoading ? "Loading..." : `${total} order(s) with items left to pack, ${selected.size} selected`}
          </Text>
          <div className="flex gap-2">
            <Button size="small" variant="secondary" onClick={() => refetch()}>Refresh</Button>
            <Button size="small" variant="secondary" onClick={selectPaid}>Select paid on this page</Button>
            <Button size="small" variant="secondary" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>Clear</Button>
            <Button size="small" onClick={build} isLoading={busy} disabled={selected.size === 0}>Build list</Button>
          </div>
        </div>
        <div role="region" aria-label="Table, scrollable" tabIndex={0} className="max-h-96 overflow-auto">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Pack</Table.HeaderCell>
                <Table.HeaderCell>Order</Table.HeaderCell>
                <Table.HeaderCell>Placed</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Units</Table.HeaderCell>
                <Table.HeaderCell>Payment</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {orders.map((o) => (
                <Table.Row key={o.id}>
                  <Table.Cell><Checkbox aria-label={`Pack order ${o.number}`} checked={selected.has(o.id)} onCheckedChange={(v) => toggle(o.id, v === true)} /></Table.Cell>
                  <Table.Cell><a className="text-ui-fg-base underline" href={`/app/orders/${o.id}`}>#{o.number}</a></Table.Cell>
                  <Table.Cell className="whitespace-nowrap">{dateTime(o.placed_at)}</Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{o.units_to_pack}</Table.Cell>
                  <Table.Cell><Badge size="2xsmall" color={o.paid ? "green" : "orange"}>{o.paid ? "Paid" : "Not paid yet"}</Badge></Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
        {total > PAGE ? (
          <Table.Pagination
            count={total}
            pageSize={PAGE}
            pageIndex={Math.floor(offset / PAGE)}
            pageCount={Math.max(1, Math.ceil(total / PAGE))}
            canPreviousPage={offset > 0}
            canNextPage={offset + PAGE < total}
            previousPage={() => setOffset(Math.max(0, offset - PAGE))}
            nextPage={() => setOffset(offset + PAGE)}
          />
        ) : null}
        {!isLoading && orders.length === 0 && <div className="px-6 py-6"><Text size="small" className="text-ui-fg-subtle">Nothing to pack.</Text></div>}
      </Container>

      {list && (
        <Container className="p-0">
          <div className="rf-no-print flex items-center justify-between px-6 py-4">
            <Heading level="h2">Pick list</Heading>
            <Button size="small" onClick={() => window.print()}>Print</Button>
          </div>
          <div className="rf-print-area px-6 pb-6">
            <h2 style={{ fontSize: 18, fontWeight: 700 }}>Rapid Fire pick list</h2>
            {(list.unpaid_count ?? 0) > 0 && (
              <p role="alert" style={{ fontSize: 13, fontWeight: 700, border: "2px solid #000", padding: 6, margin: "6px 0" }}>
                {list.unpaid_count} order(s) are UNPAID, DO NOT PACK. They are left out of the pick list below and marked in the by-order section.
              </p>
            )}
            {(list.dropped?.length ?? 0) > 0 && (
              <p style={{ fontSize: 12 }}>Left off this list: {list.dropped!.length} order(s) (canceled, imported or not found).</p>
            )}
            <p style={{ fontSize: 12 }}>
              {dateTime(list.generated_at)} · {list.orders.length} order(s) · {list.total_units} unit(s)
            </p>
            {list.categories.map((c) => (
              <div key={c.category} className="rf-cat">
                <h3 style={{ fontSize: 15, fontWeight: 700, marginTop: 12 }}>{c.category} ({c.units})</h3>
                {c.brands.map((b) => (
                  <table key={b.brand} className="rf-pick">
                    <caption style={{ textAlign: "left", fontWeight: 600, fontSize: 13, padding: "4px 0" }}>{b.brand} ({b.units})</caption>
                    <thead>
                      <tr><th>Qty</th><th>Item</th><th>SKU</th><th>Orders</th><th>Picked</th></tr>
                    </thead>
                    <tbody>
                      {b.items.map((i) => (
                        <tr key={i.key}>
                          <td><strong>{i.quantity}</strong></td>
                          <td>{i.title}{i.variant ? ` - ${i.variant}` : ""}</td>
                          <td>{i.sku ?? ""}</td>
                          <td>{i.orders.map((o) => `#${o.order_number}${o.quantity > 1 ? ` x${o.quantity}` : ""}`).join(", ")}</td>
                          <td>[ ]</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}
              </div>
            ))}
            <h3 style={{ fontSize: 15, fontWeight: 700, marginTop: 18 }}>By order</h3>
            {list.orders.map((o) => (
              <table key={o.order_id} className="rf-order" style={{ marginTop: 8 }}>
                <caption style={{ textAlign: "left", fontWeight: 600, fontSize: 13 }}>{o.paid === false ? "UNPAID, DO NOT PACK | " : ""}Order #{o.order_number}{o.delivery_window ? ` | ${o.delivery_window}` : ""} ({o.units} {o.units === 1 ? "unit" : "units"}) [ ] packed</caption>
                <tbody>
                  {o.lines.map((l, idx) => (
                    <tr key={idx}><td><strong>{l.quantity}</strong></td><td>{l.title}{l.variant ? ` - ${l.variant}` : ""}</td><td>{l.sku ?? ""}</td></tr>
                  ))}
                </tbody>
              </table>
            ))}
          </div>
        </Container>
      )}
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Packing list",
  icon: ListBullet,
  nested: "/orders",
  rank: 2,
})

export default PackingListPage
