import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Channels } from "@medusajs/icons"
import { Alert, Badge, Button, Checkbox, Container, Heading, Input, Select, Table, Text, Textarea, toast, Toaster, usePrompt } from "@medusajs/ui"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { type BulkResult, type StaffFlag, staffRequest, useStaffMe, when } from "../../lib/staff-api"

import { FounderQueue } from "../../lib/staff-proposals"

const PAGE = 30
const VIEWS = {
  fulfil: { label: "Waiting to be fulfilled" },
  ship: { label: "Fulfilled, waiting to ship" },
  open: { label: "All open orders" },
} as const
type ViewKey = keyof typeof VIEWS
const CARRIERS = [
  { key: "auto", label: "Detect" },
  { key: "usps", label: "USPS" },
  { key: "ups", label: "UPS" },
  { key: "fedex", label: "FedEx" },
  { key: "dhl", label: "DHL" },
  { key: "ontrac", label: "OnTrac" },
  { key: "other", label: "Other" },
]

type OrderRow = {
  delivery_window?: string | null
  id: string
  display_id: number
  custom_display_id?: string | null
  number?: string
  imported?: boolean
  status: string
  payment_status: string
  paid: boolean
  fulfillment_status: string
  created_at: string
  total: number
  currency_code: string
}

const PAYMENT_COLOR: Record<string, "green" | "orange" | "grey" | "red"> = { captured: "green", authorized: "orange", partially_captured: "orange", not_paid: "orange", canceled: "red" }

async function listOrders(view: ViewKey, cursor: number) {
  return staffRequest<{ orders: OrderRow[]; next_cursor: number | null }>(`/orders?view=${view}&limit=${PAGE}&cursor=${cursor}`)
}

type StageReport = {
  counts: Record<string, number>
  late_hours: number
  late: Array<{ id: string; number: string; stage: string; hours_waiting: number }>
  truncated: boolean
}
const STAGE_LABEL: Record<string, string> = {
  awaiting_payment: "Awaiting payment",
  paid_unpacked: "Paid, not packed",
  packed_unshipped: "Packed, not shipped",
  shipped: "Shipped",
}
const age = (hours: number) => hours >= 48 ? `${Math.round(hours / 24)} days` : `${Math.round(hours)} h`

const Stages = () => {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["order-stages"],
    queryFn: () => staffRequest<StageReport>("/orders/stages"),
    refetchInterval: 60_000,
  })
  return (
    <Container className="flex flex-col gap-y-3 px-6 py-4">
      <Heading level="h2">Where open orders are waiting</Heading>
      {isLoading ? (
        <Text size="small" className="text-ui-fg-subtle">Loading...</Text>
      ) : isError || !data ? (
        <Text size="small" className="text-ui-fg-subtle">Could not load the stage counts.</Text>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(STAGE_LABEL).map(([stage, label]) => (
              <div key={stage} className="rounded-lg border p-3">
                <Text size="small" className="text-ui-fg-subtle">{label}</Text>
                <Text size="xlarge" weight="plus">{data.counts[stage]}</Text>
              </div>
            ))}
          </div>
          <Heading level="h3">Late paid orders</Heading>
          <Text size="small" className="text-ui-fg-subtle">Paid orders waiting more than {data.late_hours} hours to be packed or shipped. This is a report threshold.</Text>
          {data.late.length === 0 ? <Text size="small">No late paid orders in this report.</Text> : (
            <ul className="flex flex-col gap-y-2">
              {data.late.map((order) => (
                <li key={order.id} className="flex flex-wrap items-center gap-x-3 border-t py-2">
                  <Link to={`/orders/${order.id}`} className="text-ui-fg-interactive">#{order.number}</Link>
                  <Text size="small">{STAGE_LABEL[order.stage] ?? order.stage}, waiting {age(order.hours_waiting)}</Text>
                </li>
              ))}
            </ul>
          )}
          {data.counts.late > data.late.length && <Text size="small">Showing the oldest {data.late.length} of {data.counts.late} late paid orders.</Text>}
          {data.truncated && <Text size="small" className="text-ui-fg-subtle">Very many actionable orders: the oldest 2,000 are counted. Shipped orders are counted separately.</Text>}
        </>
      )}
    </Container>
  )
}

const FindByNumber = () => {
  const [value, setValue] = useState("")
  const [submitted, setSubmitted] = useState("")
  const { data, isFetching, isError, error } = useQuery({
    queryKey: ["order-number", submitted],
    queryFn: () => staffRequest<{ orders: OrderRow[] }>(`/orders?number=${encodeURIComponent(submitted)}`),
    enabled: submitted !== "",
  })
  return (
    <Container className="flex flex-col gap-y-2 px-6 py-4">
      <Heading level="h2">Find an order by its number</Heading>
      <form
        className="flex items-end gap-x-2"
        onSubmit={(e) => {
          e.preventDefault()
          setSubmitted(value.trim())
        }}
      >
        <label className="flex flex-col gap-y-1">
          <Text size="small" className="text-ui-fg-subtle">The number the customer quotes (exact)</Text>
          <Input size="small" className="w-56" aria-label="Order number" value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        <Button size="small" type="submit" variant="secondary" isLoading={isFetching} disabled={!value.trim()}>Find</Button>
      </form>
      {isError && <Alert variant="error">{(error as Error).message}</Alert>}
      {submitted && !isFetching && !isError && (data?.orders.length ?? 0) === 0 && <Text size="small" className="text-ui-fg-subtle">No order has that number.</Text>}
      {(data?.orders ?? []).map((o) => (
        <div key={o.id} className="flex flex-wrap items-center gap-x-3 border-t py-1.5">
          <Link to={`/orders/${o.id}`} className="text-ui-fg-interactive">#{o.number ?? o.display_id}</Link>
          {o.imported && <Badge size="2xsmall" color="grey">Imported history</Badge>}
          <Text size="small" className="text-ui-fg-subtle">{when(o.created_at)}</Text>
          <Text size="small">{o.status}, payment {o.payment_status.replace(/_/g, " ")}, {o.fulfillment_status.replace(/_/g, " ")}</Text>
          {o.paid === false && <Text size="small" className="text-ui-fg-subtle">Payment incomplete</Text>}
        </div>
      ))}
    </Container>
  )
}

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(amount)

const FollowUps = () => {
  const queryClient = useQueryClient()
  const me = useStaffMe()
  const { data } = useQuery({ queryKey: ["staff-follow-ups"], queryFn: () => staffRequest<{ flags: StaffFlag[] }>("/flags?flag=rep_follow_up&open=1&limit=20") })
  const resolve = useMutation({
    mutationFn: (flag: StaffFlag) =>
      staffRequest("/flags", { method: "POST", body: JSON.stringify({ action: "resolve", target_type: flag.target_type, target_id: flag.target_id, flag: flag.flag }) }),
    onSuccess: () => {
      toast.success("Marked as followed up")
      void queryClient.invalidateQueries({ queryKey: ["staff-follow-ups"] })
    },
    onError: (e) => toast.error((e as Error).message),
  })
  const flags = data?.flags ?? []
  return (
    <Container className="flex flex-col gap-y-2 px-6 py-4">
      <Heading level="h2">Canceled orders to follow up</Heading>
      {flags.length === 0 ? (
        <Text size="small" className="text-ui-fg-subtle">
          Nothing waiting. Flag a canceled order from its page when a person should contact the customer.
        </Text>
      ) : (
        flags.map((f) => (
          <div key={f.id} className="flex items-center justify-between gap-x-3 border-t py-2">
            <div className="flex flex-col">
              <Link to={`/orders/${f.target_id}`} className="text-ui-fg-interactive">
                Order #{f.display_id ?? f.target_id}
              </Link>
              <Text size="small" className="text-ui-fg-subtle">
                {f.reason ?? "No reason given"} - flagged {when(f.set_at)}
              </Text>
            </div>
            <Button size="small" variant="secondary" disabled={!me.can("orders.notes") || resolve.isPending} onClick={() => resolve.mutate(f)}>
              Done
            </Button>
          </div>
        ))
      )}
    </Container>
  )
}

const OrderToolsPage = () => {
  const queryClient = useQueryClient()
  const prompt = usePrompt()
  const me = useStaffMe()
  const [view, setView] = useState<ViewKey>("fulfil")
  // cursors[i] is where page i starts; the server scans newest first and says where the next page starts
  const [cursors, setCursors] = useState<number[]>([0])
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [tracking, setTracking] = useState<Record<string, { carrier: string; number: string }>>({})
  const [note, setNote] = useState("")
  const [notify, setNotify] = useState(true)
  const [results, setResults] = useState<BulkResult[] | null>(null)

  const { data, isLoading, isError, error } = useQuery({ queryKey: ["order-tools", view, cursors[page]], queryFn: () => listOrders(view, cursors[page]), placeholderData: keepPreviousData })
  const orders = data?.orders ?? []
  const nextCursor = data?.next_cursor ?? null
  const allSelected = orders.length > 0 && orders.every((o) => selected.has(o.id))

  const run = useMutation({
    mutationFn: (action: "fulfil" | "ship" | "note") =>
      staffRequest<{ results: BulkResult[]; done: number; skipped: number; failed: number }>("/orders/bulk", {
        method: "POST",
        body: JSON.stringify({
          action,
          notify_customer: action === "note" ? undefined : notify,
          note: action === "note" ? note : undefined,
          orders: [...selected].map((order_id) => {
            const t = tracking[order_id]
            return action === "ship" && t?.number?.trim()
              ? { order_id, tracking_number: t.number.trim(), carrier: t.carrier && t.carrier !== "auto" ? t.carrier : null }
              : { order_id }
          }),
        }),
      }),
    onSuccess: (r, action) => {
      setResults(r.results)
      if (r.failed === 0) {
        toast.success(`${r.done} done, ${r.skipped} skipped`)
      } else {
        toast.warning(`${r.done} done, ${r.skipped} skipped, ${r.failed} failed. See the list below.`)
      }
      if (action === "note") setNote("")
      setSelected(new Set())
      void queryClient.invalidateQueries({ queryKey: ["order-tools"] })
    },
    onError: (e) => toast.error((e as Error).message),
  })

  const confirmAndRun = async (action: "fulfil" | "ship" | "note") => {
    const n = selected.size
    const text =
      action === "fulfil"
        ? `Mark ${n} order${n === 1 ? "" : "s"} fulfilled? Stock is taken off the shelf. Unpaid orders are refused and imported history is skipped.${notify ? " The customer is emailed when the order ships." : ""}`
        : action === "ship"
          ? `Mark ${n} order${n === 1 ? "" : "s"} shipped${notify ? " and email the customers" : " without emailing the customers"}?`
          : `Add this note to ${n} order${n === 1 ? "" : "s"}?`
    const ok = await prompt({ title: "Please confirm", description: text, confirmText: "Yes, do it", cancelText: "Cancel" })
    if (ok) run.mutate(action)
  }

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected)
    if (on) next.add(id)
    else next.delete(id)
    setSelected(next)
  }

  return (
    <div className="flex flex-col gap-y-3">
      <Toaster />
      <FounderQueue />
      <Stages />
      <FindByNumber />
      <FollowUps />
      <Container className="flex flex-col gap-y-4 px-6 py-4">
        <div>
          <Heading level="h1">Order tools</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Select several orders and fulfil, ship or add a note in one go. Each order is handled on its own and reported back. Unpaid Cash App orders cannot be
            fulfilled until you mark them paid.
          </Text>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex w-64 flex-col gap-y-1">
            <Text size="small" weight="plus">Show</Text>
            <Select
              size="small"
              value={view}
              onValueChange={(v) => {
                setView(v as ViewKey)
                setPage(0)
                setCursors([0])
                setSelected(new Set())
              }}
            >
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                {(Object.keys(VIEWS) as ViewKey[]).map((k) => (
                  <Select.Item key={k} value={k}>
                    {VIEWS[k].label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
          <Button size="small" disabled={!selected.size || run.isPending || !me.can("orders.fulfil")} onClick={() => confirmAndRun("fulfil")}>
            Mark fulfilled
          </Button>
          <Button size="small" disabled={!selected.size || run.isPending || !me.can("orders.fulfil")} onClick={() => confirmAndRun("ship")}>
            Mark shipped
          </Button>
          <div className="flex items-center gap-x-2 pb-1">
            <Checkbox id="notify" checked={notify} onCheckedChange={(v) => setNotify(v === true)} />
            <label htmlFor="notify">
              <Text size="small">Email the customer (the shipped email goes out when an order is marked shipped)</Text>
            </label>
          </div>
          <Text size="small" className="pb-1 text-ui-fg-subtle">
            {selected.size} selected
          </Text>
        </div>
        <div className="flex flex-col gap-y-2 sm:flex-row sm:items-end">
          <label className="flex flex-1 flex-col gap-y-1">
            <Text size="small" weight="plus">Note for the selected orders (staff only)</Text>
            <Textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Visible to staff only, never to the customer" />
          </label>
          <Button size="small" variant="secondary" disabled={!selected.size || !note.trim() || run.isPending || !me.can("orders.notes")} onClick={() => confirmAndRun("note")}>
            Add note
          </Button>
        </div>
      </Container>

      {results && (
        <Container className="flex flex-col gap-y-2 px-6 py-4">
          <div className="flex items-center justify-between">
            <Heading level="h2">Last run</Heading>
            <Button size="small" variant="transparent" onClick={() => setResults(null)}>
              Dismiss
            </Button>
          </div>
          {results.map((r) => (
            <div key={r.order_id} className="flex items-center gap-x-3 border-t py-1.5">
              <Badge size="2xsmall" color={r.status === "done" ? "green" : r.status === "skipped" ? "grey" : "red"}>
                {r.status}
              </Badge>
              <Link to={`/orders/${r.order_id}`} className="text-ui-fg-interactive">
                #{r.display_id ?? r.order_id}
              </Link>
              <Text size="small">{r.message}</Text>
            </div>
          ))}
        </Container>
      )}

      <Container className="p-0">
        {isError ? (
          <div className="p-6">
            <Alert variant="error">{(error as Error).message}</Alert>
          </div>
        ) : isLoading ? (
          <Text className="p-6 text-ui-fg-subtle">Loading...</Text>
        ) : orders.length === 0 ? (
          <Text className="p-6 text-ui-fg-subtle">No orders in this list.</Text>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell className="w-10">
                      <Checkbox
                        aria-label="Select all on this page"
                        checked={allSelected}
                        onCheckedChange={(v) => setSelected(v === true ? new Set([...selected, ...orders.map((o) => o.id)]) : new Set([...selected].filter((id) => !orders.some((o) => o.id === id))))}
                      />
                    </Table.HeaderCell>
                    <Table.HeaderCell>Order</Table.HeaderCell>
                    <Table.HeaderCell>Placed</Table.HeaderCell>
                    <Table.HeaderCell>Payment</Table.HeaderCell>
                    <Table.HeaderCell>Fulfilment</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">Total</Table.HeaderCell>
                    <Table.HeaderCell>Tracking (when marking shipped)</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {orders.map((o) => (
                    <Table.Row key={o.id}>
                      <Table.Cell>
                        <Checkbox aria-label={`Select order ${o.number ?? o.display_id}`} checked={selected.has(o.id)} onCheckedChange={(v) => toggle(o.id, v === true)} />
                      </Table.Cell>
                      <Table.Cell>
                        <Link to={`/orders/${o.id}`} className="text-ui-fg-interactive">
                          #{o.number ?? o.display_id}
                        </Link>
                      </Table.Cell>
                      <Table.Cell className="text-ui-fg-subtle">{when(o.created_at)}{o.delivery_window && <Text size="small">Delivery: {o.delivery_window}</Text>}</Table.Cell>
                      <Table.Cell>
                        <Badge size="2xsmall" color={PAYMENT_COLOR[o.payment_status] ?? "grey"}>
                          {o.payment_status.replace(/_/g, " ")}
                        </Badge>
                        {o.paid === false && <Text size="small" className="text-ui-fg-subtle">Payment incomplete</Text>}
                      </Table.Cell>
                      <Table.Cell>{o.fulfillment_status.replace(/_/g, " ")}</Table.Cell>
                      <Table.Cell className="text-right tabular-nums">{money(o.total, o.currency_code)}</Table.Cell>
                      <Table.Cell>
                        {selected.has(o.id) ? (
                          <div className="flex gap-x-2">
                            <Select size="small" value={tracking[o.id]?.carrier ?? "auto"} onValueChange={(carrier) => setTracking({ ...tracking, [o.id]: { carrier, number: tracking[o.id]?.number ?? "" } })}>
                              <Select.Trigger className="w-28" aria-label={`Carrier for order ${o.display_id}`}>
                                <Select.Value />
                              </Select.Trigger>
                              <Select.Content>
                                {CARRIERS.map((c) => (
                                  <Select.Item key={c.key} value={c.key}>
                                    {c.label}
                                  </Select.Item>
                                ))}
                              </Select.Content>
                            </Select>
                            <Input
                              size="small"
                              className="w-48"
                              aria-label={`Tracking number for order ${o.display_id}`}
                              placeholder="Tracking number (optional)"
                              value={tracking[o.id]?.number ?? ""}
                              onChange={(e) => setTracking({ ...tracking, [o.id]: { carrier: tracking[o.id]?.carrier ?? "auto", number: e.target.value } })}
                            />
                          </div>
                        ) : (
                          <Text size="small" className="text-ui-fg-muted">Select the order to add</Text>
                        )}
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
            <div className="flex items-center justify-between border-t px-6 py-3">
              <Text size="small" className="text-ui-fg-subtle">
                {orders.length} orders on this page. Page {page + 1}
              </Text>
              <div className="flex gap-x-2">
                <Button size="small" variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <Button
                  size="small"
                  variant="secondary"
                  disabled={nextCursor === null}
                  onClick={() => {
                    if (nextCursor !== null) {
                      setCursors([...cursors.slice(0, page + 1), nextCursor])
                      setPage(page + 1)
                    }
                  }}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Order tools",
  icon: Channels,
  nested: "/orders",
  rank: 1,
})

export default OrderToolsPage
