import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { CurrencyDollar } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  Checkbox,
  Heading,
  Input,
  Table,
  Text,
  toast,
  usePrompt,
} from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import {
  cancelUnpaid,
  CashAppPayment,
  formatAge,
  formatDateTime,
  formatMoney,
  listAwaiting,
  runAutoCancel,
} from "./cashapp-api"
import { useStaffMe } from "../../lib/staff-api"
import { MarkPaidDrawer } from "./components/mark-paid-drawer"

const PAGE = 50

const CashAppPaymentsPage = () => {
  const [offset, setOffset] = useState(0)
  const [search, setSearch] = useState("")
  const [saysPaid, setSaysPaid] = useState(false)
  const [paying, setPaying] = useState<CashAppPayment | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const prompt = usePrompt()
  // Hides what the server would refuse anyway (lib/staff/gate.ts enforces); owners and managers only.
  const me = useStaffMe()

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["cashapp-payments", offset, search, saysPaid],
    queryFn: () => listAwaiting(offset, PAGE, { q: search, saysPaid }),
    refetchInterval: 60_000,
  })

  // When the last row of the last page goes (paid or canceled), step back so the page is not empty.
  useEffect(() => {
    if (!data) return
    const back = offsetAfterEmptyPage(offset, data.payments.length, data.count, PAGE)
    if (back !== null) setOffset(back)
  }, [data, offset])

  const cancel = async (payment: CashAppPayment) => {
    const confirmed = await prompt({
      title: `Cancel order #${payment.display_id ?? ""}?`,
      description: `Only do this if no Cash App payment of ${formatMoney(payment.amount)} with note ${payment.reference} arrived. The order is canceled and its stock is released.`,
      confirmText: "Cancel order",
      cancelText: "Keep waiting",
    })
    if (!confirmed) return
    setBusyId(payment.payment_id)
    try {
      await cancelUnpaid(payment.payment_id)
      toast.success(`Order #${payment.display_id ?? ""} canceled`)
      await refetch()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusyId(null)
    }
  }

  const autoCancel = async () => {
    try {
      const preview = await runAutoCancel(true)
      if (preview.canceled.length === 0) {
        toast.info(`Nothing is overdue (window for new orders: ${preview.window_hours} h)`)
        return
      }
      const confirmed = await prompt({
        title: `Cancel ${preview.canceled.length} overdue order(s)?`,
        description: `These Cash App orders are unpaid past the time each one was told (${preview.window_hours} h for new orders): ${preview.canceled
          .map((c) => `#${c.display_id ?? "?"} (${c.reference ?? "no reference"})`)
          .join(", ")}. The scheduled job would cancel them too.`,
        confirmText: "Cancel them",
        cancelText: "Not now",
      })
      if (!confirmed) return
      const result = await runAutoCancel(false)
      toast.success(`Canceled ${result.canceled.length} overdue order(s)`)
      await refetch()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const payments = data?.payments ?? []

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-start justify-between gap-4 px-6 py-4">
        <div className="flex flex-col gap-y-1">
          <Heading level="h1">Cash App payments</Heading>
          <Text size="small" className="text-ui-fg-subtle max-w-2xl">
            Orders waiting for a Cash App payment
            {data?.config.cashtag ? ` to $${data.config.cashtag}` : ""}. Mark an order paid only after the
            money is in the store's Cash App account with the reference in the note. Unpaid orders are canceled
            automatically after {data?.config.auto_cancel_hours ?? 48} h for new orders (+{data?.config.reported_grace_hours ?? 24} h
            when the customer reported paying). An order already waiting keeps the time it was told. Do not fulfill an order until it is marked paid.
          </Text>
        </div>
        <Button variant="secondary" size="small" onClick={autoCancel} disabled={!me.can("payments.cancel_unpaid")}>
          Cancel overdue now
        </Button>
      </div>

      {data?.config.problems.length ? (
        <div className="bg-ui-bg-subtle px-6 py-3">
          {data.config.problems.map((problem) => (
            <Text key={problem} size="small" className="text-ui-fg-error">
              {problem}
            </Text>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-4 px-6 py-3">
        <label className="flex flex-col gap-y-1">
          <Text size="small" className="text-ui-fg-subtle">Search order number, reference, amount or name</Text>
          <Input size="small" className="w-72" aria-label="Search Cash App payments" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0) }} />
        </label>
        <label className="flex items-center gap-x-2 pb-1">
          <Checkbox checked={saysPaid} onCheckedChange={(v) => { setSaysPaid(v === true); setOffset(0) }} />
          <Text size="small">Only orders where the customer says they paid</Text>
        </label>
        {data && (search.trim() || saysPaid) ? (
          <Text size="small" className="pb-1 text-ui-fg-subtle">{data.count} of {data.total ?? data.count} shown</Text>
        ) : null}
      </div>
      {data?.truncated ? (
        <div className="bg-ui-bg-subtle px-6 py-3">
          <Text size="small" className="text-ui-fg-error">More than 5,000 payments are waiting: only the oldest 5,000 are listed. Cancel or mark paid the old ones first.</Text>
        </div>
      ) : null}

      {error ? (
        <div className="px-6 py-4">
          <Text className="text-ui-fg-error">{(error as Error).message}</Text>
        </div>
      ) : (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Reference</Table.HeaderCell>
              <Table.HeaderCell>Order</Table.HeaderCell>
              <Table.HeaderCell>Amount</Table.HeaderCell>
              <Table.HeaderCell>Customer says</Table.HeaderCell>
              <Table.HeaderCell>Waiting</Table.HeaderCell>
              <Table.HeaderCell>Auto-cancel</Table.HeaderCell>
              <Table.HeaderCell className="text-right">Actions</Table.HeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {payments.map((p) => (
                <Table.Row key={p.payment_id}>
                  <Table.Cell>
                    <span className="font-mono font-medium">{p.reference ?? "-"}</span>
                  </Table.Cell>
                  <Table.Cell>
                    {p.order_id ? (
                      <Link to={`/orders/${p.order_id}`} className="text-ui-fg-interactive">
                        #{p.display_id}
                      </Link>
                    ) : (
                      "-"
                    )}
                    <div className="text-ui-fg-subtle text-xs">{p.email}</div>
                  </Table.Cell>
                  <Table.Cell>
                    <span className="font-medium">{formatMoney(p.amount, p.currency_code)}</span>
                  </Table.Cell>
                  <Table.Cell>
                    {p.customer_reported_name ? (
                      <div className="flex flex-col">
                        <Badge size="2xsmall" color="blue">
                          Says paid
                        </Badge>
                        <span className="text-xs">{p.customer_reported_name}</span>
                        <span className="text-ui-fg-subtle text-xs">
                          {formatDateTime(p.customer_reported_at)}
                        </span>
                      </div>
                    ) : (
                      <span className="text-ui-fg-muted text-xs">Nothing yet</span>
                    )}
                  </Table.Cell>
                  <Table.Cell>
                    <span title={p.placed_at ?? ""}>{formatAge(p.age_hours)}</span>
                    {p.active_fulfillments > 0 && (
                      <div>
                        <Badge size="2xsmall" color="red">
                          Fulfilled while unpaid
                        </Badge>
                      </div>
                    )}
                  </Table.Cell>
                  <Table.Cell>
                    <span className="text-xs">{formatDateTime(p.auto_cancel_at)}</span>
                  </Table.Cell>
                  <Table.Cell className="text-right">
                    <div className="flex justify-end gap-x-2">
                      <Button
                        size="small"
                        onClick={() => setPaying(p)}
                        disabled={busyId === p.payment_id || !me.can("payments.mark_paid")}
                        title={me.can("payments.mark_paid") ? undefined : "Only an owner or manager can mark an order paid"}
                      >
                        Mark paid
                      </Button>
                      <Button
                        size="small"
                        variant="secondary"
                        onClick={() => cancel(p)}
                        isLoading={busyId === p.payment_id}
                        disabled={!me.can("payments.cancel_unpaid")}
                        title={me.can("payments.cancel_unpaid") ? undefined : "Only an owner or manager can cancel unpaid orders"}
                      >
                        Cancel unpaid
                      </Button>
                    </div>
                  </Table.Cell>
                </Table.Row>
              ))}
          </Table.Body>
        </Table>
      )}

      {data && data.count > PAGE ? (
        <Table.Pagination
          count={data.count}
          pageSize={PAGE}
          pageIndex={Math.floor(offset / PAGE)}
          pageCount={Math.max(1, Math.ceil(data.count / PAGE))}
          canPreviousPage={offset > 0}
          canNextPage={offset + PAGE < data.count}
          previousPage={() => setOffset(Math.max(0, offset - PAGE))}
          nextPage={() => setOffset(offset + PAGE)}
        />
      ) : null}

      {!error && (isLoading || payments.length === 0) && (
        <div className="px-6 py-6">
          <Text size="small" className="text-ui-fg-subtle">
            {isLoading ? "Loading..." : "No Cash App orders are waiting for payment."}
          </Text>
        </div>
      )}

      <MarkPaidDrawer
        payment={paying}
        onClose={() => setPaying(null)}
        onDone={() => {
          setPaying(null)
          refetch()
        }}
      />
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Cash App payments",
  icon: CurrencyDollar,
  nested: "/orders",
  rank: 3,
})

export default CashAppPaymentsPage
