import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Button, Container, Heading, Input, Label, Text } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useId, useMemo, useState } from "react"
import { useStaffMe } from "../lib/staff-api"
import { friendRefundWarning, type FriendOrderView } from "../lib/friend-rewards-words"
import { allocationFromRefund, allocationNote } from "../../modules/loyalty/lib/refund-allocation"
import { toCents } from "../../modules/affiliate/lib/money"
import { paymentRefundCeilingCents } from "../../modules/loyalty/lib/refund-ceiling"
import { receivedUnits, type ReceiptRound } from "../../modules/loyalty/lib/return-receipts"

type Refund = { id: string; amount: number; raw_amount?: unknown; note?: string | null; metadata?: Record<string, unknown> | null }
type Payment = { id: string; captures?: Array<{ amount: number; raw_amount?: unknown }>; refunds?: Refund[] }
type ReturnLine = { id: string; item_id: string; quantity: number; received_quantity: unknown; item?: { title?: string; variant_title?: string; variant_sku?: string } }
type RecordedReturn = { id: string; display_id?: number; canceled_at?: string | null; items?: ReturnLine[] }
type Order = { currency_code: string; status: string; returns?: RecordedReturn[]; payment_collections?: Array<{ payments?: Payment[] }> }

type PendingRefund = { key: string; body: { amount: number; note: string }; values: Record<"items" | "shipping" | "tax", string>; links: Record<string, string> }
type ActiveRefund = PendingRefund & { paymentId: string }
const pendingKey = (paymentId: string) => `staff-refund:${paymentId}`
const activeKey = (orderId: string) => `staff-refund-order:${orderId}`
function readRecord(key: string, strict = false): PendingRefund | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") } catch {
    if (strict) throw new Error("Could not read the saved refund. Check the payment before trying again.")
    return null
  }
}
function readActive(orderId: string, paymentIds: string[], strict = false): ActiveRefund | null {
  const active = readRecord(activeKey(orderId), strict) as ActiveRefund | null
  if (active) return active
  for (const paymentId of paymentIds) {
    const pending = readRecord(pendingKey(paymentId), strict)
    if (pending) return { ...pending, paymentId }
  }
  return null
}
function withRefundStorage<T>(orderId: string, run: () => T): Promise<T> {
  if (!navigator.locks) throw new Error("Use a current browser on HTTPS to safely coordinate refunds across tabs.")
  // Storage events arrive later. Serialize admission and compare-and-delete across tabs now.
  return navigator.locks.request(activeKey(orderId), run)
}
function clearPending(orderId: string, operation: ActiveRefund) {
  return withRefundStorage(orderId, () => {
    for (const key of [activeKey(orderId), pendingKey(operation.paymentId)]) {
      if (readRecord(key, true)?.key === operation.key) localStorage.removeItem(key)
    }
  })
}

async function request<T>(path: string, body?: unknown, operationKey?: string): Promise<T> {
  const response = await fetch(path, { credentials: "include", ...(body ? {
    method: "POST", headers: { "Content-Type": "application/json", ...(operationKey ? { "Idempotency-Key": operationKey } : {}) }, body: JSON.stringify(body),
  } : {}) })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.message ?? "Could not save the refund allocation"), { code: result.code })
  return result as T
}

function missingAllocation(refund: Refund) {
  try { allocationFromRefund(refund, toCents(refund.amount)); return false } catch { return true }
}

function AllocationForm({ orderId, paymentIds, payment, refund, returns, refresh, pending, blocked, syncPending, friend }: {
  friend?: FriendOrderView | null; orderId: string; paymentIds: string[]; payment: Payment; refund?: Refund; returns: RecordedReturn[]; refresh: () => void
  pending: ActiveRefund | null; blocked: boolean; syncPending: () => void
}) {
  const id = useId()
  let original: ReturnType<typeof allocationFromRefund> | null = null
  if (refund) {
    try { original = allocationFromRefund(refund, toCents(refund.amount), true) } catch { /* Missing totals are entered by staff. */ }
  }
  const [values, setValues] = useState(() => pending?.values ?? ({
    items: original ? (original.items_cents / 100).toFixed(2) : "0",
    shipping: original ? (original.shipping_cents / 100).toFixed(2) : "0",
    tax: original ? (original.tax_cents / 100).toFixed(2) : "0",
  }))
  const [links, setLinks] = useState<Record<string, string>>(pending?.links ?? {})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  // "recorded": a native refund row carries the key, so staff finish it; "clear": no row, staff clear the intent.
  const [unconfirmed, setUnconfirmed] = useState<false | "clear" | "recorded">(false)
  const [clearing, setClearing] = useState(false)
  const [clearNote, setClearNote] = useState("")
  useEffect(() => {
    if (refund) return
    setValues(pending?.values ?? { items: "0", shipping: "0", tax: "0" })
    setLinks(pending?.links ?? {})
  }, [pending, refund])
  const total = toCents(values.items) + toCents(values.shipping) + toCents(values.tax)
  // The server's ceiling (same helper as planWholeCentRefund): exact captures minus refunds, rounded once, at least 0.01.
  const remaining = paymentRefundCeilingCents(payment)
  const limit = refund ? toCents(refund.amount) : remaining
  const matchedCents = Object.values(links).reduce((sum, value) => sum + toCents(value), 0)
  const validLinks = Object.values(links).every((value) => /^\d+(\.\d{1,2})?$/.test(value)) && matchedCents <= toCents(values.items)
  const valid = validLinks && Object.values(values).every((value) => /^\d+(\.\d{1,2})?$/.test(value)) && total > 0 && (refund ? total === limit : total <= limit)
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`
  // Staff only: a refund that takes a friend order under the programme minimum takes the reward back.
  const friendWarning = refund ? null : friendRefundWarning(friend, toCents(values.items))
  return (
    <form className="space-y-3 px-6 py-4" onSubmit={async (event) => {
      event.preventDefault()
      if ((!valid && !pending) || busy || blocked) return
      setBusy(true)
      setError("")
      setMessage("")
      const allocation = {
        items_cents: toCents(values.items), shipping_cents: toCents(values.shipping), tax_cents: toCents(values.tax),
        return_links: Object.entries(links).filter(([, value]) => toCents(value) > 0)
          .map(([return_item_id, value]) => ({ return_item_id, amount_cents: toCents(value) })),
      }
      try {
        const path = `/admin/payments/${encodeURIComponent(payment.id)}`
        if (refund) {
          const result = await request<{ complete: boolean }>(`${path}/refunds/${encodeURIComponent(refund.id)}/allocation`, allocation)
          setMessage(result.complete ? "Allocation recorded. Rewards reconciled." : "Allocation recorded. Other refunds still need allocation.")
        } else {
          const operation = await withRefundStorage(orderId, () => {
            // Stored identity wins over stale tab state, even before a storage event arrives.
            const active = readActive(orderId, paymentIds, true)
            if (active) {
              if (active.paymentId !== payment.id) throw new Error("Another payment on this order has a refund awaiting confirmation.")
              // Adopt older payment-keyed records unchanged, before any retry can leave this tab.
              if (!readRecord(activeKey(orderId), true)) localStorage.setItem(activeKey(orderId), JSON.stringify(active))
              return active
            }
            // A retry click for an operation another tab already cleared must not become new money.
            if (pending) return null
            const created: ActiveRefund = {
              paymentId: payment.id, key: crypto.randomUUID(),
              body: { amount: total / 100, note: allocationNote(allocation) }, values, links,
            }
            // Admission holds the order lock and all its payment records are absent.
            // Never rewrite an existing operation from component state.
            localStorage.setItem(activeKey(orderId), JSON.stringify(created))
            return created
          })
          syncPending()
          if (!operation) return
          try {
            await request(`${path}/refund`, operation.body, operation.key)
          } catch (failure) {
            // Only an explicit server refusal before intent/provider work permits correction.
            if ((failure as { code?: string })?.code === "refund_not_started") await clearPending(orderId, operation)
            throw failure
          }
          await clearPending(orderId, operation)
          setMessage("Refund recorded")
        }
        refresh()
      } catch (failure) {
        const code = (failure as { code?: string })?.code
        if (code === "refund_unconfirmed") setUnconfirmed("clear")
        if (code === "refund_recorded_unconfirmed") setUnconfirmed("recorded")
        setError(failure instanceof Error ? failure.message : "Could not save. Check the payment before trying again.")
      } finally { if (!refund) syncPending(); setBusy(false) }
    }}>
      <Text size="small" weight="plus">{refund ? `Allocate existing ${money(limit)} refund` : `${money(remaining)} remaining on payment`}</Text>
      {refund && <Text size="small" className="text-ui-fg-subtle">Records what was already refunded. No cash is sent.</Text>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {(["items", "shipping", "tax"] as const).map((part) => (
          <div key={part} className="space-y-1">
            <Label htmlFor={`${id}-${part}`}>{part === "items" ? "Items ($)" : part === "shipping" ? "Shipping ($)" : "Tax ($)"}</Label>
            <Input id={`${id}-${part}`} inputMode="decimal" value={values[part]} disabled={busy || !!pending || blocked || !!original}
              onChange={(event) => { setMessage(""); setValues({ ...values, [part]: event.target.value }) }} />
          </div>
        ))}
      </div>
      {original && <Text size="small" className="text-ui-fg-subtle">Original allocation totals are fixed. Complete only the return attribution below.</Text>}
      <fieldset className="space-y-2" aria-describedby={`${id}-return-help`}>
        <legend className="text-sm font-medium">Item money for recorded returns ($)</legend>
        <Text id={`${id}-return-help`} size="small" className="text-ui-fg-subtle">Enter only item money in this refund for each return below. Leave zero for independent item refunds. These amounts are included in Items, not added to the total.</Text>
        {returns.length ? returns.flatMap((row, index) => (row.items ?? []).map((line) => (
          <div key={line.id} className="space-y-1">
            <Label htmlFor={`${id}-${line.id}`}>Return {row.display_id ?? index + 1}: {line.item?.title ?? "Order item"}
              {line.item?.variant_title ? ` / ${line.item.variant_title}` : ""}
              {line.item?.variant_sku ? ` / SKU ${line.item.variant_sku}` : ""} ({String(line.received_quantity ?? "…")} of {line.quantity} received)</Label>
            <Input id={`${id}-${line.id}`} data-return-item-id={line.id} inputMode="decimal" disabled={busy || !!pending || blocked}
              value={links[line.id] ?? "0"} onChange={(event) => { setMessage(""); setLinks({ ...links, [line.id]: event.target.value }) }} />
          </div>
        ))) : <Text size="small" className="text-ui-fg-subtle">No recorded returns. Item money counts as an independent refund.</Text>}
        <Text size="small">Independent item money: {money(Math.max(0, toCents(values.items) - matchedCents))}</Text>
        {!validLinks && <Text size="small" className="text-ui-fg-error" role="alert">Return amounts must be whole cents and cannot exceed Items.</Text>}
      </fieldset>
      <Text size="small">Total: {money(total)}{refund && total !== limit ? `; must equal ${money(limit)}` : ""}</Text>
      {friendWarning && <Text size="small" className="text-ui-fg-error" role="status" data-testid="friend-refund-warning">{friendWarning}</Text>}
      <Button type="submit" size="small" disabled={(!valid && !pending) || busy || blocked} isLoading={busy}>{refund ? "Record allocation" : `${pending ? "Retry refund" : "Refund"} ${money(pending ? toCents(pending.body.amount) : total)}`}</Button>
      {pending && <Text size="small">This refund is awaiting confirmation. Retry to check and finish the same refund before starting another.</Text>}
      {pending && unconfirmed && !clearing && (
        <Button type="button" size="small" variant="secondary" disabled={busy} onClick={() => setClearing(true)}>
          {unconfirmed === "recorded" ? "Finish recorded refund (check the gateway first)" : "Clear unconfirmed refund (check the gateway first)"}
        </Button>
      )}
      {pending && unconfirmed && clearing && (
        <div className="space-y-2" role="group" aria-label={unconfirmed === "recorded" ? "Finish recorded refund" : "Clear unconfirmed refund"}>
          {unconfirmed === "recorded"
            ? <Text size="small">The payment already holds this refund, but it was never confirmed here. Finishing records it on the order without sending money again. Only do this if the payment gateway shows the refund was sent.</Text>
            : <Text size="small">Only clear this if the payment gateway shows the refund was NOT sent. Clearing lets a new refund start; if the money did move, it would be refunded twice.</Text>}
          <Label htmlFor={`${id}-clear-note`}>{unconfirmed === "recorded" ? "What did you check? (required, kept on the order)" : "Why is it safe to clear? (required, kept on the order)"}</Label>
          <Input id={`${id}-clear-note`} value={clearNote} maxLength={500} disabled={busy} onChange={(event) => setClearNote(event.target.value)} />
          <div className="flex gap-2">
            <Button type="button" size="small" variant="danger" isLoading={busy} disabled={busy || clearNote.trim().length < 5} onClick={async () => {
              setBusy(true)
              setError("")
              try {
                const replay = async () => {
                  // Replaying the same key books the adopted refund with no second provider call.
                  await request(`/admin/payments/${encodeURIComponent(payment.id)}/refund`, pending.body, pending.key)
                  await clearPending(orderId, pending)
                  setMessage("Refund recorded")
                }
                const adoptedNow = () => {
                  // Adoption is done: leave the confirm step at once so a failed replay is finished with "Retry refund".
                  setUnconfirmed(false)
                  setClearing(false)
                  setClearNote("")
                }
                let result: { adopted?: number } = {}
                try {
                  result = await request<{ adopted?: number }>(`/admin/payments/${encodeURIComponent(payment.id)}/refund/clear-unconfirmed`, { note: clearNote.trim() })
                } catch (failure) {
                  // An earlier confirm already adopted it: nothing is left to clear, so just replay.
                  if (unconfirmed === "recorded" && failure instanceof Error && /no unconfirmed refund/i.test(failure.message)) result = { adopted: 1 }
                  else throw failure
                }
                if (result.adopted) {
                  adoptedNow()
                  await replay()
                } else {
                  await clearPending(orderId, pending)
                  setUnconfirmed(false)
                  setClearing(false)
                  setClearNote("")
                  setMessage("Unconfirmed refund cleared. You can start the refund again.")
                }
                refresh()
              } catch (failure) {
                setError(failure instanceof Error ? failure.message : "Could not clear. Check the payment before trying again.")
              } finally { syncPending(); setBusy(false) }
            }}>{unconfirmed === "recorded" ? "Confirm: finish recorded refund" : "Confirm: clear it"}</Button>
            <Button type="button" size="small" variant="secondary" disabled={busy} onClick={() => setClearing(false)}>Cancel</Button>
          </div>
        </div>
      )}
      {blocked && <Text size="small">Another payment on this order has a refund awaiting confirmation. Finish that refund before starting another.</Text>}
      {error && <Text size="small" className="text-ui-fg-error" role="alert">{error}</Text>}
      {message && <Text size="small" role="status">{message}</Text>}
    </form>
  )
}

const OrderRefundAllocationWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const queryClient = useQueryClient()
  const staff = useStaffMe()
  const key = ["refund-allocation-order", order.id]
  // "returns.items.*", never single fields of it: named one by one, Medusa leaves the quantities out.
  const { data, isLoading, error } = useQuery({ queryKey: key, queryFn: () => request<{ order: Order }>(
    `/admin/orders/${encodeURIComponent(order.id)}?fields=currency_code,status,payment_collections.payments.id,payment_collections.payments.captures.amount,payment_collections.payments.captures.raw_amount,payment_collections.payments.refunds.id,payment_collections.payments.refunds.amount,payment_collections.payments.refunds.raw_amount,payment_collections.payments.refunds.note,payment_collections.payments.refunds.metadata,returns.id,returns.display_id,returns.canceled_at,returns.items.*,returns.items.item.title,returns.items.item.variant_title,returns.items.item.variant_sku`
  ) })
  // The line of a return knows only its last round, so the number shown comes from all rounds; until they are there it is open.
  const { data: receipts } = useQuery({ queryKey: [...key, "receipts"], enabled: !!data?.order.returns?.length, queryFn: () => request<{ order_changes?: ReceiptRound[] }>(
    `/admin/orders/${encodeURIComponent(order.id)}/changes?status=confirmed&change_type=return_receive&fields=id,return_id,actions.action,actions.details`,
  ) })
  // Staff only, and only a hint: a failed read simply shows no warning.
  const { data: friend } = useQuery({ queryKey: [...key, "friend"], retry: false, queryFn: () => request<FriendOrderView>(`/admin/loyalty/friends/orders/${encodeURIComponent(order.id)}`) })
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: key })
    queryClient.invalidateQueries({ queryKey: ["orders"] })
    queryClient.invalidateQueries({ queryKey: ["rewards-summary"] })
  }
  const payments = useMemo(() => data?.order.payment_collections?.flatMap((collection) => collection.payments ?? []) ?? [], [data])
  const paymentIds = useMemo(() => payments.map((payment) => payment.id), [payments])
  const [pending, setPending] = useState(() => readActive(order.id, paymentIds))
  const syncPending = useCallback(() => setPending(readActive(order.id, paymentIds)), [order.id, paymentIds])
  useEffect(() => {
    syncPending()
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === activeKey(order.id) || paymentIds.some((id) => pendingKey(id) === event.key)) syncPending()
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [order.id, paymentIds, syncPending])
  if (!staff.can("payments.refund")) return null
  if (data && data.order.currency_code !== "usd") return null
  const rounds = receipts?.order_changes
  const returns = (data?.order.returns ?? []).filter((row) => !row.canceled_at).map((row) => ({ ...row, items: (row.items ?? []).map((line) => ({ ...line,
    received_quantity: rounds && receivedUnits({ ...line, return_id: row.id }, rounds) })) }))
  return (
    <Container className="divide-y p-0">
      <div className="space-y-1 px-6 py-4">
        <Heading level="h2">Refund allocation</Heading>
        <Text size="small" className="text-ui-fg-subtle">Enter items and shipping before tax, with all tax in the tax field, so rewards reverse accurately. Cash App and crypto refunds still require a manual payment.</Text>
      </div>
      {isLoading ? <Text className="px-6 py-4">Loading payments...</Text> : error ? <Text className="px-6 py-4 text-ui-fg-error" role="alert">{error.message}</Text> : !payments.length ? <Text className="px-6 py-4">No payments to refund.</Text> : payments.map((payment) => (
        <div key={payment.id}>
          {(payment.refunds ?? []).filter(missingAllocation).map((refund) => <AllocationForm key={refund.id} orderId={order.id} paymentIds={paymentIds} payment={payment} refund={refund} returns={returns} refresh={refresh} pending={null} blocked={false} syncPending={syncPending} />)}
          {(pending?.paymentId === payment.id || (data?.order.status !== "canceled" && paymentRefundCeilingCents(payment) > 0))
            && <AllocationForm friend={friend} orderId={order.id} paymentIds={paymentIds} payment={payment} returns={returns} refresh={refresh} pending={pending?.paymentId === payment.id ? pending : null} blocked={!!pending && pending.paymentId !== payment.id} syncPending={syncPending} />}
        </div>
      ))}
    </Container>
  )
}

export const config = defineWidgetConfig({ zone: "order.details.after" })
export default OrderRefundAllocationWidget
