import { Alert, Container, Heading, Input, Label, Table, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "include" })
  if (!response.ok) throw new Error("Could not load results. Try again.")
  return response.json()
}

type CampaignResults = { definition: string; campaigns: Array<{ campaign_id: string; sent: number; failed: number; pending: number; orders: number }> }

export const CampaignResultsPanel = () => {
  const [days, setDays] = useState(7)
  const query = useQuery({ queryKey: ["campaign-results", days], queryFn: () => read<CampaignResults>(`/admin/email/campaigns/results?days=${days}`) })
  return <Container className="flex flex-col gap-y-3 px-6 py-4">
    <Heading level="h2">Campaign results</Heading>
    <Label htmlFor="campaign-result-days">Days after each successful send (1 to 90)</Label>
    <Input id="campaign-result-days" type="number" min={1} max={90} value={days} onChange={(e) => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= 90) setDays(n) }} />
    {query.isPending && <Text size="small">Loading results...</Text>}
    {query.error && <Alert variant="error">{query.error.message}</Alert>}
    {query.data && <>
      <Text size="small" className="text-ui-fg-subtle">{query.data.definition} Latest 25 campaigns. Failed counts include earlier attempts.</Text>
      {!query.data.campaigns.length ? <Text size="small">No campaign sends recorded.</Text> : <div className="overflow-x-auto"><Table>
        <Table.Header><Table.Row>{["Campaign id", "Sent recipients", "Failed attempts", "Pending", "Later orders"].map((s) => <Table.HeaderCell key={s}>{s}</Table.HeaderCell>)}</Table.Row></Table.Header>
        <Table.Body>{query.data.campaigns.map((c) => <Table.Row key={c.campaign_id}>{[c.campaign_id, c.sent, c.failed, c.pending, c.orders].map((v, i) => <Table.Cell key={i}>{v}</Table.Cell>)}</Table.Row>)}</Table.Body>
      </Table></div>}
    </>}
  </Container>
}

type ImpactRow = { currency_code: string; orders: number; promotion_discount_cents: number; payment_discount_cents: number; payment_fee_cents: number; store_credit_cents: number; promotion_orders: number; payment_discount_orders: number; payment_fee_orders: number; store_credit_orders: number }
type Impact = { definition: string; currencies: ImpactRow[] }

export const DealImpactPanel = () => {
  const query = useQuery({ queryKey: ["deal-impact", 30], queryFn: () => read<Impact>("/admin/deals-fees/impact?days=30") })
  return <Container className="flex flex-col gap-y-3 px-6 py-4">
    <Heading level="h2">Applied costs over the last 30 days</Heading>
    {query.isPending && <Text size="small">Loading applied costs...</Text>}
    {query.error && <Alert variant="error">{query.error.message}</Alert>}
    {query.data && <>
      <Text size="small" className="text-ui-fg-subtle">{query.data.definition}</Text>
      {!query.data.currencies.length && <Text size="small">No qualifying paid orders in this window.</Text>}
      {query.data.currencies.map((row) => <div key={row.currency_code}>
        <Text weight="plus">{row.currency_code.toUpperCase()}: {row.orders} orders</Text>
        <Table><Table.Header><Table.Row><Table.HeaderCell>Applied rule</Table.HeaderCell><Table.HeaderCell>Amount</Table.HeaderCell><Table.HeaderCell>Orders affected</Table.HeaderCell></Table.Row></Table.Header>
          <Table.Body>{([
            ["Promotions", row.promotion_discount_cents, row.promotion_orders],
            ["Payment discount", row.payment_discount_cents, row.payment_discount_orders],
            ["Payment fee", row.payment_fee_cents, row.payment_fee_orders],
            ["Store credit redeemed", row.store_credit_cents, row.store_credit_orders],
          ] as const).map(([label, cents, count]) => <Table.Row key={label}><Table.Cell>{label}</Table.Cell><Table.Cell>{new Intl.NumberFormat("en-US", { style: "currency", currency: row.currency_code }).format(cents / 100)}</Table.Cell><Table.Cell>{count}</Table.Cell></Table.Row>)}</Table.Body>
        </Table>
      </div>)}
    </>}
  </Container>
}
