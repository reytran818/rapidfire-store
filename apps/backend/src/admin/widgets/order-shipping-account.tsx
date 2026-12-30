import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Alert, Badge, Button, Container, Heading, Input, Label, Select, Text, toast } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { AccountSelect, LinksPendingAlert, LoadError, MixedBadge } from "../components/shipping-accounts/parts"
import { useStaffMe } from "../lib/staff-api"
import { accountLabel, BASIS_TEXT, day, needsReason, orderLabel, REASON_TEXT, shippingRequest, type AccountLabel, type AssignmentView, type MatchingHealth, SHIPPING_LINK } from "../lib/shipping-accounts-api"

type OrderView = {
  order: { id: string; display_id: number | null; customer_id: string | null; has_account: boolean }
  current: (AssignmentView & { account: AccountLabel | null }) | null
  history: Array<AssignmentView & { account: AccountLabel | null }>
  suggestion: {
    basis: string
    account: AccountLabel | null
    usable: boolean
    mixed: boolean
    current_accounts: AccountLabel[]
    matches: Array<{ order_id: string; display_id: number | null; reasons: string[]; account: AccountLabel | null }>
    match_count: number
  } | null
  matching: MatchingHealth
  links_pending?: boolean
  matched_customers: string[]
  accounts: AccountLabel[]
  rules: { min_reason: number; default_rule: string }
}

// Order page: which shipping account to use and why, assign or override (override needs a reason), and the history.
const OrderShippingAccountWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const me = useStaffMe()
  const canAssign = me.can("orders.fulfil")
  const qc = useQueryClient()
  const key = ["shipping-accounts", "order", order.id]
  const { data, error, isLoading, isFetching, refetch } = useQuery({ queryKey: key, queryFn: () => shippingRequest<OrderView>(`/orders/${order.id}`) })
  const [chosen, setChosen] = useState("")
  const [reason, setReason] = useState("")
  const [confirm, setConfirm] = useState("none")
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!data) return
    setChosen(data.current?.account_id ?? (data.suggestion?.usable ? data.suggestion.account?.id ?? "" : ""))
    setConfirm(data.current?.customer_id && !data.order.has_account ? data.current.customer_id : "none")
  }, [data])

  if (isLoading) return <Container><Text size="small">Loading shipping account...</Text></Container>
  if (error || !data) return <Container><LoadError what="the shipping account" error={error} onRetry={() => refetch()} retrying={isFetching} /></Container>

  const s = data.suggestion
  if (!s) {
    // Customer matching is off (no matching key on the server). That is a set-up step, not an error on every order:
    // one quiet line for the people who can set it up (the owner, `settings.edit`), nothing for anyone else unless
    // the order already has an account to show.
    const canSetUp = me.can("settings.edit")
    if (!canSetUp && !data.current) return null
    return (
      <Container className="flex flex-col gap-2">
        <Heading level="h2">Shipping account</Heading>
        {(data.current || canSetUp) && (
          <Text size="small" weight="plus">
            Current: {data.current ? accountLabel(data.current.account) : "Not assigned yet"}
          </Text>
        )}
        {canSetUp && (
          <Text size="small" className="text-ui-fg-subtle" data-testid="shipping-accounts-not-set-up">
            Shipping accounts are not set up yet.
          </Text>
        )}
        <LinksPendingAlert count={data.links_pending ? 1 : 0} orderId={order.id} canRepair={canAssign} onDone={() => qc.invalidateQueries({ queryKey: ["shipping-accounts"] })} />
      </Container>
    )
  }
  const isOverride = needsReason(s, chosen)
  const save = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const result = await shippingRequest<{ unchanged: boolean; is_override: boolean; links?: string }>(`/orders/${order.id}`, {
        account_id: chosen,
        reason: reason.trim() || null,
        confirm_customer_id: confirm === "none" ? null : confirm,
      })
      if (result.links === "needs_repair") toast.warning("Shipping account saved. Its links still need repair.")
      else toast.success(result.unchanged ? "No change" : result.is_override ? "Override saved and logged" : "Shipping account saved")
      setReason("")
      await qc.invalidateQueries({ queryKey: ["shipping-accounts"] })
    } catch (e) {
      setMessage((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Container className="flex flex-col gap-3">
      <Heading level="h2">Shipping account</Heading>
      {data.matching.message && <Alert variant="warning">{data.matching.message}</Alert>}
      <LinksPendingAlert count={data.links_pending ? 1 : 0} orderId={order.id} canRepair={canAssign} onDone={() => qc.invalidateQueries({ queryKey: ["shipping-accounts"] })} />
      <div className="flex flex-col gap-1">
        <Text size="small" weight="plus">
          Current: {data.current ? accountLabel(data.current.account) : "Not assigned yet"}
        </Text>
        {data.current?.is_override && (
          <Badge size="2xsmall" color="orange">
            Override: {data.current.reason}
          </Badge>
        )}
      </div>
      <div className="flex flex-col gap-1 rounded-md border border-ui-border-base p-3">
        <Text size="small" weight="plus">
          Suggested: {s.account ? accountLabel(s.account) : "No active account"}
          {s.account && !s.usable ? ` (${s.account.status}: choose another and give a reason)` : ""}
        </Text>
        <Text size="small" className="text-ui-fg-subtle">
          {BASIS_TEXT[s.basis] ?? s.basis}
        </Text>
        {s.mixed && (
          <div className="flex flex-col gap-1">
            <MixedBadge />
            <Text size="small">Accounts in use now: {s.current_accounts.map((a) => accountLabel(a)).join(", ")}</Text>
          </div>
        )}
        {s.matches.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {s.matches.slice(0, 5).map((m) => (
              <li key={m.order_id}>
                <Text size="small">
                  <Link to={`/orders/${m.order_id}`} className={SHIPPING_LINK}>
                    {orderLabel(m)}
                  </Link>{" "}
                  on {accountLabel(m.account)}: {m.reasons.map((r) => REASON_TEXT[r] ?? r).join(", ")}
                </Text>
              </li>
            ))}
            {s.match_count > 5 && <Text size="small">and {s.match_count - 5} more earlier orders</Text>}
          </ul>
        )}
      </div>
      {canAssign ? (
        <div className="flex flex-col gap-2">
          <AccountSelect id={`ship-acc-${order.id}`} label="Ship on" accounts={data.accounts} value={chosen} onChange={setChosen} />
          {data.matched_customers.length > 0 && (
            <div className="flex flex-col gap-1">
              <Label htmlFor={`ship-confirm-${order.id}`} size="small">
                This guest order matches a customer account. Confirm it is theirs?
              </Label>
              <Select size="small" value={confirm} onValueChange={setConfirm}>
                <Select.Trigger id={`ship-confirm-${order.id}`} aria-label="Confirm customer">
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="none">Not confirmed (keep as guest)</Select.Item>
                  {data.matched_customers.map((id) => (
                    <Select.Item key={id} value={id}>
                      Yes: {id}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>
          )}
          {isOverride && (
            <div className="flex flex-col gap-1">
              <Label htmlFor={`ship-reason-${order.id}`} size="small">
                Reason for using another account than the customer's (at least {data.rules.min_reason} characters, logged)
              </Label>
              <Input id={`ship-reason-${order.id}`} size="small" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          )}
          {s.basis === "new" && (
            <Text size="small" className="text-ui-fg-subtle">
              {data.rules.default_rule}
            </Text>
          )}
          {message && (
            <Text size="small" className="text-ui-fg-error" role="alert">
              {message}
            </Text>
          )}
          <div>
            <Button size="small" variant="secondary" onClick={save} isLoading={busy} disabled={!chosen || (isOverride && reason.trim().length < data.rules.min_reason)}>
              {data.current ? "Change account" : "Assign account"}
            </Button>
          </div>
        </div>
      ) : (
        <Text size="small" className="text-ui-fg-subtle">Packing staff, managers and owners can assign accounts.</Text>
      )}
      {data.history.length > 1 && (
        <div className="flex flex-col gap-1">
          <Text size="small" weight="plus">History</Text>
          <ul className="flex flex-col gap-0.5">
            {data.history.map((h) => (
              <li key={h.id}>
                <Text size="small">
                  {day(h.created_at)}: {accountLabel(h.account)}
                  {h.superseded_at ? " (replaced)" : " (current)"}
                  {h.is_override ? `, override: ${h.reason}` : ""}
                </Text>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.side.after",
})

export default OrderShippingAccountWidget
