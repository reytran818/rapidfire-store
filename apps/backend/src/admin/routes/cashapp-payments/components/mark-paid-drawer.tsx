import { Button, Drawer, Heading, Input, Label, Text, Textarea, toast } from "@medusajs/ui"
import { useEffect, useState } from "react"
import { CashAppPayment, formatMoney, markPaid } from "../cashapp-api"

type Props = {
  payment: CashAppPayment | null
  onClose: () => void
  onDone: () => void
}

// Staff type the amount they actually received; it must equal the order total.
// The expected amount is shown next to the field, never pre-filled.
export const MarkPaidDrawer = ({ payment, onClose, onDone }: Props) => {
  const [amount, setAmount] = useState("")
  const [txnId, setTxnId] = useState("")
  const [note, setNote] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setAmount("")
    setTxnId("")
    setNote("")
    setError(null)
  }, [payment?.payment_id])

  const submit = async () => {
    if (!payment) return
    setBusy(true)
    setError(null)
    try {
      const result = await markPaid(payment.payment_id, {
        amount_received: amount.trim(),
        cashapp_txn_id: txnId.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      toast.success(
        result.already_captured
          ? `Order #${payment.display_id ?? ""} was already marked paid`
          : `Order #${payment.display_id ?? ""} marked paid`
      )
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer open={!!payment} onOpenChange={(open) => !open && onClose()}>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title asChild>
            <Heading>Mark paid</Heading>
          </Drawer.Title>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4">
          {payment && (
            <div className="bg-ui-bg-subtle rounded-lg p-3">
              <Text size="small" className="text-ui-fg-subtle">
                Order #{payment.display_id} · {payment.email}
              </Text>
              <Text weight="plus">
                Expect {formatMoney(payment.amount, payment.currency_code)} to ${payment.cashtag} with note{" "}
                <span className="font-mono">{payment.reference}</span>
              </Text>
              {payment.customer_reported_name && (
                <Text size="small" className="text-ui-fg-subtle">
                  Customer says they paid from: {payment.customer_reported_name}
                </Text>
              )}
            </div>
          )}
          <Text size="small" className="text-ui-fg-subtle">
            Only mark paid after you see the money in the store's Cash App account. If the amount differs, do not
            mark paid: edit the order or refund the difference first.
          </Text>
          <div className="flex flex-col gap-y-2">
            <Label htmlFor="cashapp-amount">Amount received</Label>
            <Input
              id="cashapp-amount"
              inputMode="decimal"
              placeholder="e.g. 54.98"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="flex flex-col gap-y-2">
            <Label htmlFor="cashapp-txn">Cash App transaction ID (required)</Label>
            <Input
              id="cashapp-txn"
              placeholder="e.g. #D1A2B3C4"
              aria-required="true"
              value={txnId}
              onChange={(e) => setTxnId(e.target.value)}
              autoComplete="off"
            />
          </div>
          <Text size="small" className="text-ui-fg-subtle">
            Copy the transaction ID from the deposit in Cash App. One deposit can confirm only one order.
          </Text>
          <div className="flex flex-col gap-y-2">
            <Label htmlFor="cashapp-note">Staff note (optional, never shown to the customer)</Label>
            <Textarea id="cashapp-note" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {error && (
            <Text size="small" className="text-ui-fg-error" role="alert">
              {error}
            </Text>
          )}
        </Drawer.Body>
        <Drawer.Footer>
          <Drawer.Close asChild>
            <Button variant="secondary" disabled={busy}>
              Close
            </Button>
          </Drawer.Close>
          <Button onClick={submit} isLoading={busy} disabled={!amount.trim() || !txnId.replace(/^#+/, "").trim()}>
            Mark paid
          </Button>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}
