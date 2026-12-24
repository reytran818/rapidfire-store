import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Button, Container, Heading, Text, toast, usePrompt } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState, type ReactNode } from "react"
import {
  cancelUnpaid,
  EVENT_LABEL,
  formatAge,
  formatDateTime,
  formatMoney,
  getOrderCashApp,
  getUserLabel,
} from "../routes/cashapp-payments/cashapp-api"
import { MarkPaidDrawer } from "../routes/cashapp-payments/components/mark-paid-drawer"
import { useStaffMe } from "../lib/staff-api"

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-2 items-start gap-4 px-6 py-2">
    <Text size="small" weight="plus" leading="compact" className="text-ui-fg-subtle">
      {label}
    </Text>
    <div className="text-ui-fg-base text-sm leading-5 break-words">{children}</div>
  </div>
)

const STATUS = {
  awaiting_payment: { label: "Awaiting Cash App payment", color: "orange" },
  paid: { label: "Paid (confirmed by staff)", color: "green" },
  canceled: { label: "Canceled", color: "grey" },
} as const

// Shown on every order page; renders nothing unless the order was placed with Cash App.
const OrderCashAppWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const [paying, setPaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const prompt = usePrompt()
  const queryClient = useQueryClient()
  // Hides what the server would refuse anyway (lib/staff/gate.ts enforces); owners and managers only.
  const me = useStaffMe()
  const { data, refetch } = useQuery({
    queryKey: ["cashapp-order", order.id],
    queryFn: () => getOrderCashApp(order.id),
  })
  const cashapp = data?.cashapp
  const capturedBy = cashapp?.captured_by ?? null
  const { data: capturer } = useQuery({
    queryKey: ["cashapp-user", capturedBy],
    queryFn: () => getUserLabel(capturedBy as string),
    enabled: !!capturedBy,
  })
  if (!cashapp) {
    return null
  }
  const status = STATUS[cashapp.status]
  const awaiting = cashapp.status === "awaiting_payment"

  const done = async () => {
    setPaying(false)
    await refetch()
    // Refresh the core order sections (payment status, summary).
    await queryClient.invalidateQueries({ queryKey: ["orders"] })
  }

  const cancel = async () => {
    const confirmed = await prompt({
      title: "Cancel this unpaid order?",
      description: `Only do this if no Cash App payment of ${formatMoney(cashapp.amount)} with note ${cashapp.reference} arrived. The order is canceled and its stock is released.`,
      confirmText: "Cancel order",
      cancelText: "Keep waiting",
    })
    if (!confirmed) return
    setBusy(true)
    try {
      await cancelUnpaid(cashapp.payment_id)
      toast.success("Order canceled")
      await done()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Cash App payment</Heading>
        <Badge color={status.color}>{status.label}</Badge>
      </div>
      {awaiting && (
        <div className="bg-ui-bg-subtle px-6 py-3">
          <Text size="small" weight="plus" className="text-ui-fg-error">
            Do not fulfill this order until the payment is confirmed.
          </Text>
          <Text size="small" className="text-ui-fg-subtle">
            Check the store's Cash App account for {formatMoney(cashapp.amount)} with the note {cashapp.reference}.
          </Text>
        </div>
      )}
      <div className="py-2">
        <Row label="Reference">
          <span className="font-mono">{cashapp.reference ?? "-"}</span>
        </Row>
        <Row label="Amount">{formatMoney(cashapp.amount, cashapp.currency_code)}</Row>
        <Row label="Pay to">{cashapp.cashtag ? `$${cashapp.cashtag}` : "-"}</Row>
        <Row label="Placed">
          {formatDateTime(cashapp.placed_at)} ({formatAge(cashapp.age_hours)} ago)
        </Row>
        {awaiting && <Row label="Auto-cancel">{formatDateTime(cashapp.auto_cancel_at)}</Row>}
        <Row label="Customer says">
          {cashapp.customer_reported_name
            ? `Paid from ${cashapp.customer_reported_name} (${formatDateTime(cashapp.customer_reported_at)})`
            : "Nothing reported"}
        </Row>
        {cashapp.status === "paid" && (
          <>
            <Row label="Confirmed">
              {formatDateTime(cashapp.captured_at)} by {capturer ?? cashapp.captured_by ?? "unknown"}
            </Row>
            <Row label="Cash App txn">{cashapp.cashapp_txn_id ?? "-"}</Row>
            {cashapp.staff_note && <Row label="Staff note">{cashapp.staff_note}</Row>}
          </>
        )}
        {cashapp.status === "canceled" && (
          <Row label="Canceled">
            {formatDateTime(cashapp.canceled_at)}
            {cashapp.cancel_reason ? `: ${cashapp.cancel_reason}` : ""}
          </Row>
        )}
      </div>
      {cashapp.events && cashapp.events.length > 0 && (
        <div className="px-6 py-3">
          <Text size="small" weight="plus" className="mb-1">
            History (staff only)
          </Text>
          <ul className="flex flex-col gap-y-1">
            {cashapp.events.map((e, i) => (
              <li key={i} className="text-ui-fg-subtle text-xs">
                {formatDateTime(e.created_at)}: {EVENT_LABEL[e.action] ?? e.action}
                {e.actor_type === "staff" && e.actor_id ? ` by ${e.actor_id}` : ""}
                {typeof e.details?.cashapp_txn_id === "string" ? ` (txn ${e.details.cashapp_txn_id})` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      {awaiting && (
        <div className="flex justify-end gap-x-2 px-6 py-4">
          <Button size="small" variant="secondary" onClick={cancel} isLoading={busy} disabled={!me.can("payments.cancel_unpaid")} title={me.can("payments.cancel_unpaid") ? undefined : "Only an owner or manager can cancel unpaid orders"}>
            Cancel unpaid
          </Button>
          <Button size="small" onClick={() => setPaying(true)} disabled={busy || !me.can("payments.mark_paid")} title={me.can("payments.mark_paid") ? undefined : "Only an owner or manager can mark an order paid"}>
            Mark paid
          </Button>
        </div>
      )}
      <MarkPaidDrawer payment={paying ? cashapp : null} onClose={() => setPaying(false)} onDone={done} />
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.side.before",
})

export default OrderCashAppWidget
