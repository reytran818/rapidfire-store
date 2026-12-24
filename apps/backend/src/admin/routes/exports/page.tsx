import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Alert, Button, Checkbox, Container, Heading, Input, Label, Text, toast } from "@medusajs/ui"
import { useState } from "react"
import { download, qs } from "../../lib/inventory-api"

const iso = (d: Date) => d.toISOString().slice(0, 10)

const ExportsPage = () => {
  const [ack, setAck] = useState(false)
  const [from, setFrom] = useState(iso(new Date(Date.now() - 29 * 86_400_000)))
  const [to, setTo] = useState(iso(new Date()))
  const [busy, setBusy] = useState<string | null>(null)

  const run = async (kind: "customers" | "orders" | "audience") => {
    setBusy(kind)
    try {
      const params = kind === "orders" ? { confirm_pii: true, from, to } : { confirm_pii: true }
      await download(`/admin/exports/${kind}${qs(params)}`, `${kind}.csv`)
      toast.success("Download started")
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <Heading level="h1">Exports</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          CSV files of customers and orders. Products and the plain order list can also be exported from their own pages; these
          add customer totals and ship-to details. Stock and sales exports live on Restock by file and Sales report.
        </Text>
      </Container>
      <Alert variant="warning">
        These files contain customers' personal information (names, emails, phone numbers, cities). Keep them private, do not
        send them by chat or email, and delete them when you are done. Each download is logged with who made it and how many rows,
        never the contents.
      </Alert>
      <Container className="flex flex-col gap-4 px-6 py-4">
        <div className="flex items-center gap-2">
          <Checkbox id="ex-ack" checked={ack} onCheckedChange={(v) => setAck(v === true)} />
          <Label htmlFor="ex-ack" size="small">I understand this file has personal information and I will keep it private.</Label>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <Heading level="h2">Customers</Heading>
            <Text size="small" className="text-ui-fg-subtle">Contact details, loyalty tier, paid orders, lifetime revenue, last paid order, marketing consent and whether the address is unsubscribed.</Text>
          </div>
          <Button size="small" onClick={() => run("customers")} isLoading={busy === "customers"} disabled={!ack}>Download customers CSV</Button>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <Heading level="h2">Opted-in audience</Heading>
            <Text size="small" className="text-ui-fg-subtle">Customer ids and emails of people with confirmed marketing consent who are not unsubscribed. The same list the Email campaigns page counts.</Text>
          </div>
          <Button size="small" onClick={() => run("audience")} isLoading={busy === "audience"} disabled={!ack}>Download audience CSV</Button>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <Heading level="h2">Orders</Heading>
            <Text size="small" className="text-ui-fg-subtle">By date placed: payment method and status, ship-to name and city, email, items.</Text>
          </div>
          <div>
            <Label htmlFor="ex-from" size="small">From</Label>
            <Input id="ex-from" type="date" size="small" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="ex-to" size="small">To</Label>
            <Input id="ex-to" type="date" size="small" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <Button size="small" onClick={() => run("orders")} isLoading={busy === "orders"} disabled={!ack}>Download orders CSV</Button>
        </div>
      </Container>
    </div>
  )
}

// No label: this page is reached from the Insights/Team landing page, Today and the page finder (the URL is unchanged).
export const config = defineRouteConfig({})

export default ExportsPage
