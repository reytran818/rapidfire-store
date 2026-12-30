import { Badge, Button, Container, Heading, Input, Table, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import {
  adjustCustomer,
  getCustomerRewards,
  money,
  newRequestId,
  signedMoney,
  type EarningRow,
} from "../routes/rewards/rewards-api"

const STATUS_COLOR: Record<EarningRow["status"], "orange" | "green" | "grey"> = {
  pending: "orange",
  available: "green",
  reversed: "grey",
}

const Stat = ({ label, value, hint }: { label: string; value: string; hint?: string }) => (
  <div className="flex flex-col gap-y-1 px-6 py-3">
    <Text size="small" className="text-ui-fg-subtle">
      {label}
    </Text>
    <Text size="large" weight="plus">
      {value}
    </Text>
    {hint ? (
      <Text size="xsmall" className="text-ui-fg-muted">
        {hint}
      </Text>
    ) : null}
  </div>
)

// One customer's rewards: balance, what is held or owed, per-order earnings, the ledger, and a manual adjustment
// (a reason is required; the staff user and time are written to the append-only ledger by the server).
export const RewardsPanel = ({ customerId, title = "Rewards" }: { customerId: string; title?: string }) => {
  const queryClient = useQueryClient()
  const key = ["rewards-customer", customerId]
  const { data, isLoading, error } = useQuery({ queryKey: key, queryFn: () => getCustomerRewards(customerId) })
  const [direction, setDirection] = useState<"add" | "subtract">("add")
  const [amount, setAmount] = useState("")
  const [reason, setReason] = useState("")
  const [requestId, setRequestId] = useState(newRequestId())

  const cents = Math.round(Number(amount) * 100)
  const valid = Number.isFinite(cents) && cents > 0 && reason.trim().length >= 3
  const adjust = useMutation({
    mutationFn: () =>
      adjustCustomer(customerId, {
        amount_cents: direction === "add" ? cents : -cents,
        reason: reason.trim(),
        request_id: requestId,
      }),
    onSuccess: () => {
      toast.success(direction === "add" ? "Credit added" : "Credit taken away")
      setAmount("")
      setReason("")
      setRequestId(newRequestId())
      queryClient.invalidateQueries({ queryKey: key })
      queryClient.invalidateQueries({ queryKey: ["rewards-accounts"] })
      queryClient.invalidateQueries({ queryKey: ["rewards-summary"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const s = data?.summary
  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">{title}</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Store credit is real money the customer can spend at checkout. Every change below is written to the ledger with who made it and when.
        </Text>
      </div>
      {isLoading ? (
        <Text className="px-6 py-4 text-ui-fg-subtle">Loading...</Text>
      ) : error ? (
        <Text className="px-6 py-4 text-ui-fg-error">{(error as Error).message}</Text>
      ) : !s ? (
        <Text className="px-6 py-4 text-ui-fg-subtle">No rewards account yet. Adding credit below creates one.</Text>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4">
          <Stat label="Balance" value={money(s.store_credit_cents)} hint={`${s.store_credit_cents.toLocaleString("en-US")} points`} />
          <Stat label="Available now" value={money(s.available_cents)} hint="Balance less credit set aside on bags" />
          <Stat label="Pending" value={money(s.pending_cents)} hint="Earned, inside the hold period" />
          <Stat
            label="Owed back"
            value={money(s.clawback_cents)}
            hint={s.clawback_cents > 0 ? "Blocks redemption until repaid by new rewards" : "A refund of spent credit would show here"}
          />
        </div>
      )}
      <div className="flex flex-col gap-y-3 px-6 py-4">
        <Text size="small" weight="plus">
          Adjust balance
        </Text>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex gap-x-1" role="group" aria-label="Add or take away">
            <Button size="small" variant={direction === "add" ? "primary" : "secondary"} onClick={() => setDirection("add")}>
              Add
            </Button>
            <Button size="small" variant={direction === "subtract" ? "primary" : "secondary"} onClick={() => setDirection("subtract")}>
              Take away
            </Button>
          </div>
          <div className="w-32">
            <Input aria-label="Amount in dollars" type="number" step="0.01" min="0.01" placeholder="Amount ($)" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="min-w-64 flex-1">
            <Input aria-label="Reason (required)" placeholder="Reason (required), e.g. goodwill for a late delivery" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
          </div>
          <Button size="small" disabled={!valid} isLoading={adjust.isPending} onClick={() => adjust.mutate()}>
            Save adjustment
          </Button>
        </div>
      </div>
      {data?.earnings?.length ? (
        <div className="px-6 py-4">
          <Text size="small" weight="plus" className="mb-2">
            Cash back by order
          </Text>
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Order</Table.HeaderCell>
                <Table.HeaderCell>Earned on</Table.HeaderCell>
                <Table.HeaderCell>Rate</Table.HeaderCell>
                <Table.HeaderCell>Earned</Table.HeaderCell>
                <Table.HeaderCell>Now holds</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {data.earnings.map((e) => (
                <Table.Row key={e.id}>
                  <Table.Cell>
                    <a className="text-ui-fg-interactive" href={`/app/orders/${e.order_id}`}>
                      #{e.order_display_id ?? "?"}
                    </a>
                  </Table.Cell>
                  <Table.Cell>{money(e.basis_cents)}</Table.Cell>
                  <Table.Cell>{e.rate_percent}%</Table.Cell>
                  <Table.Cell>{money(e.earned_cents)}</Table.Cell>
                  <Table.Cell>{money(e.target_cents)}</Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={STATUS_COLOR[e.status]}>
                      {e.status === "pending" && e.release_at ? `pending until ${new Date(e.release_at).toLocaleDateString()}` : e.status}
                    </Badge>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      ) : null}
      {data?.entries?.length ? (
        <div className="px-6 py-4">
          <Text size="small" weight="plus" className="mb-2">
            Ledger
          </Text>
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>When</Table.HeaderCell>
                <Table.HeaderCell>What</Table.HeaderCell>
                <Table.HeaderCell>Change</Table.HeaderCell>
                <Table.HeaderCell>Order / reason</Table.HeaderCell>
                <Table.HeaderCell>By</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {data.entries.map((e) => (
                <Table.Row key={e.id}>
                  <Table.Cell>{new Date(e.created_at).toLocaleString()}</Table.Cell>
                  <Table.Cell>{e.label}</Table.Cell>
                  <Table.Cell>
                    {signedMoney(e.delta_credit_cents)}
                    {e.delta_clawback_cents ? (
                      <span className="text-ui-fg-subtle"> ({e.delta_clawback_cents > 0 ? "owed back +" : "owed back "}
                        {money(e.delta_clawback_cents)})</span>
                    ) : null}
                  </Table.Cell>
                  <Table.Cell>
                    {e.order_id ? (
                      <a className="text-ui-fg-interactive" href={`/app/orders/${e.order_id}`}>
                        #{e.order_display_id ?? "?"}
                      </a>
                    ) : null}
                    {e.note ? <span> {e.note}</span> : null}
                  </Table.Cell>
                  <Table.Cell>{e.by ?? "system"}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      ) : null}
    </Container>
  )
}
