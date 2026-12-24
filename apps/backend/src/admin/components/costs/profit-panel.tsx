import { Alert, Badge, Container, Heading, Table, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { type ProfitGroup, getProfit, ApiError } from "../../lib/costs-api"
import { money } from "../../lib/inventory-api"

const pct = (v: number | null) => (v === null ? "n/a" : `${v}%`)

const GroupTable = ({ title, rows, empty }: { title: string; rows: ProfitGroup[]; empty: string }) => (
  <Container className="p-0">
    <div className="px-6 py-4"><Heading level="h2">{title}</Heading></div>
    {rows.length === 0 ? <div className="px-6 pb-6"><Text size="small" className="text-ui-fg-subtle">{empty}</Text></div> : (
      <Table>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Name</Table.HeaderCell>
            <Table.HeaderCell className="text-right">Allocated sales (known cost)</Table.HeaderCell>
            <Table.HeaderCell className="text-right">Cost</Table.HeaderCell>
            <Table.HeaderCell className="text-right">Profit</Table.HeaderCell>
            <Table.HeaderCell className="text-right">Margin</Table.HeaderCell>
            <Table.HeaderCell className="text-right">No cost</Table.HeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((r) => (
            <Table.Row key={r.key}>
              <Table.Cell className="whitespace-normal">{r.title}</Table.Cell>
              <Table.Cell className="text-right tabular-nums">{money(r.known_revenue_cents)}</Table.Cell>
              <Table.Cell className="text-right tabular-nums">{money(r.cogs_cents)}</Table.Cell>
              <Table.Cell className="text-right tabular-nums">{money(r.profit_cents)}</Table.Cell>
              <Table.Cell className="text-right tabular-nums">{pct(r.margin_percent)}</Table.Cell>
              <Table.Cell className="text-right tabular-nums">{r.unknown_units ? `${r.unknown_units} units, ${money(r.unknown_revenue_cents)}` : "-"}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    )}
  </Container>
)

/**
 * Profit for the range: revenue, cost of goods, delivery, gross profit, running costs, net profit and margin. Staff
 * only: the server answers 403 to roles without costs.view and the panel then renders nothing. Sales whose cost is not
 * known are counted and shown apart; they are never treated as zero cost.
 */
export const ProfitPanel = ({ params, detail = true }: { params: { from: string; to: string; include_legacy: boolean; exclude_testers: boolean }; detail?: boolean }) => {
  const { data, error } = useQuery({ queryKey: ["profit", params], queryFn: () => getProfit(params), retry: false })
  if (error instanceof ApiError && (error.status === 403 || error.status === 401)) return null
  if (error) return <Alert variant="error">{(error as Error).message}</Alert>
  if (!data) return null
  const p = data.profit
  const tile = (label: string, value: string, sub?: string) => (
    <div className="flex flex-col rounded-lg border border-ui-border-base px-4 py-3">
      <Text size="xsmall" className="text-ui-fg-subtle">{label}</Text>
      <Text size="large" weight="plus" className="tabular-nums">{value}</Text>
      {sub && <Text size="xsmall" className="text-ui-fg-subtle">{sub}</Text>}
    </div>
  )
  return (
    <>
      <Container className="px-6 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <Heading level="h2">Profit</Heading>
          <Badge size="2xsmall" color="grey">staff only</Badge>
          {p.incomplete.length > 0 && <Badge size="2xsmall" color="orange">costs incomplete</Badge>}
        </div>
        <Text size="small" className="text-ui-fg-subtle">
          Profit on {money(p.costed.sales_cents)} of sales with known cost ({p.costed.orders} orders); {money(p.uncosted.sales_cents)} of sales has no cost entered
          ({p.uncosted.orders} orders, {p.uncosted.imported_orders} imported). Orders with no cost are left out of profit, never counted as free.
        </Text>
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
          {tile("Revenue (all counted)", money(p.revenue_cents), `${p.orders} orders`)}
          {tile("Cost of goods", money(p.cogs_cents), `materials ${money(data.cogs_breakdown.materials_cents)}, labour ${money(data.cogs_breakdown.labour_cents)}`)}
          {tile("Delivery costs", money(p.delivery.cost_cents), p.delivery.unknown_orders ? `${p.delivery.unknown_orders} orders unknown` : undefined)}
          {tile(p.complete ? "Gross profit" : "Gross profit (costed orders only)", money(p.gross_profit_cents), `margin ${pct(p.gross_margin_percent)}${p.complete ? "" : `; ${money(p.uncosted.sales_cents)} of sales not included`}`)}
          {p.running.total_cents === null || p.net_profit_cents === null ? (
            tile("Running costs and net profit", "Owner and accountant only", "they include what people are paid")
          ) : (
            <>
              {tile("Running costs", money(p.running.total_cents), p.running.va_cents === null ? undefined : `people ${money(p.running.va_cents)}, other ${money(p.running.other_cents ?? 0)}`)}
              {tile(p.complete ? "Net profit" : "Net profit (costed orders only)", money(p.net_profit_cents), `margin ${pct(p.net_margin_percent)}${p.complete ? "" : "; running costs cover all sales"}`)}
            </>
          )}
        </div>
        <Text size="xsmall" className="mt-2 text-ui-fg-subtle">
          Shipping charged {money(p.delivery.shipping_charged_cents)} against delivery cost {money(p.delivery.cost_cents)} (difference {money(p.delivery.difference_cents)} on orders with a known delivery cost).
          Revenue includes shipping charged. Product and supplier sales allocate net order revenue, including shipping and tax, in proportion to line prices before discounts. Refunds and all discounts reduce those allocations; cent rounding is reconciled per order. Gross profit = costed sales - cost of goods - delivery; net profit also takes off running costs for the whole range.
        </Text>
        {p.incomplete.length > 0 && <Alert variant="warning" className="mt-3">Costs incomplete: {p.incomplete.join("; ")}.</Alert>}
      </Container>
      {detail && (
        <>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <GroupTable title="Profit by product" rows={data.by_product} empty="No paid orders with cost in this range." />
            <GroupTable title="Profit by last supplier on the item (cost is blended across lots)" rows={data.by_supplier} empty="No supplier recorded yet." />
          </div>
          {data.pay_visible && data.running_lines.length > 0 && (
            <Container className="p-0">
              <div className="px-6 py-4"><Heading level="h2">Running costs in this range</Heading></div>
              <Table>
                <Table.Body>
                  {data.running_lines.map((l) => (
                    <Table.Row key={l.id}><Table.Cell>{l.name}</Table.Cell><Table.Cell>{l.kind === "va" ? "Person" : "Other"}</Table.Cell><Table.Cell className="text-right tabular-nums">{money(l.cents)}</Table.Cell></Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </Container>
          )}
        </>
      )}
    </>
  )
}
