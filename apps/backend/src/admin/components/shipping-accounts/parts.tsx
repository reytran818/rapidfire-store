import { Alert, Badge, Button, Input, Label, Select, Table, Text, Textarea, toast } from "@medusajs/ui"
import { isRefusal } from "../../lib/refusal"
import { useState } from "react"
import { Link } from "react-router-dom"
import { accountLabel, day, orderLabel, SECRET_NOTE, shippingRequest, type AccountLabel, type AccountSummary, type PersonView, SHIPPING_LINK, SHIPPING_TARGET_LINK } from "../../lib/shipping-accounts-api"

export const StatusBadge = ({ status }: { status: string }) => (
  <Badge size="2xsmall" color={status === "active" ? "green" : status === "paused" ? "orange" : "grey"}>
    {status}
  </Badge>
)

export const MixedBadge = () => (
  <Badge size="2xsmall" color="red">
    Mixed: more than one account
  </Badge>
)

/** Pick one of the given accounts. Labels carry the carrier so two accounts with similar titles are not confused. */
export const AccountSelect = ({ id, label, accounts, value, onChange }: { id: string; label: string; accounts: AccountLabel[]; value: string; onChange: (v: string) => void }) => (
  <div className="flex flex-col gap-1">
    <Label htmlFor={id} size="small">
      {label}
    </Label>
    <Select size="small" value={value} onValueChange={onChange}>
      <Select.Trigger id={id} aria-label={label}>
        <Select.Value placeholder={<span className="text-ui-fg-subtle">Choose an account</span>} />
      </Select.Trigger>
      <Select.Content>
        {accounts.map((a) => (
          <Select.Item key={a.id} value={a.id} disabled={a.status !== "active"}>
            {accountLabel(a)}
            {a.status !== "active" ? ` (${a.status})` : ""}
          </Select.Item>
        ))}
      </Select.Content>
    </Select>
  </div>
)

type FormValues = { title: string; carrier: string; nickname: string; reference: string; notes: string; status: string }

const empty: FormValues = { title: "", carrier: "", nickname: "", reference: "", notes: "", status: "active" }

/** Create or edit an account. The server validates again and refuses anything that looks like a secret. */
export const AccountForm = ({ initial, accountId, onSaved, canEdit }: { initial?: Partial<FormValues>; accountId?: string; onSaved: (result: { to_reassign?: number }) => void; canEdit: boolean }) => {
  const [values, setValues] = useState<FormValues>({ ...empty, ...Object.fromEntries(Object.entries(initial ?? {}).map(([k, v]) => [k, v ?? ""])) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof FormValues) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }))
  const prefix = accountId ? `edit-${accountId}` : "new-account"
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const body = { title: values.title, carrier: values.carrier, nickname: values.nickname || null, reference: values.reference || null, notes: values.notes || null, status: values.status }
      const result = await shippingRequest<{ to_reassign?: number }>(accountId ? `/accounts/${accountId}` : "", body)
      toast.success(accountId ? "Account saved" : "Account added")
      if (!accountId) setValues(empty)
      onSaved(result)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <Text size="small" className="text-ui-fg-subtle">
        {SECRET_NOTE}
      </Text>
      <div className="grid gap-3 small:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${prefix}-title`} size="small">Title (required, unique)</Label>
          <Input id={`${prefix}-title`} size="small" value={values.title} onChange={set("title")} disabled={!canEdit} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${prefix}-carrier`} size="small">Carrier (required)</Label>
          <Input id={`${prefix}-carrier`} size="small" className="placeholder-ui-fg-subtle" value={values.carrier} onChange={set("carrier")} placeholder="UPS, USPS, FedEx..." disabled={!canEdit} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${prefix}-nickname`} size="small">Nickname</Label>
          <Input id={`${prefix}-nickname`} size="small" value={values.nickname} onChange={set("nickname")} disabled={!canEdit} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${prefix}-reference`} size="small">Reference (last 4 digits or an internal label)</Label>
          <Input id={`${prefix}-reference`} size="small" value={values.reference} onChange={set("reference")} disabled={!canEdit} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${prefix}-status`} size="small">Status</Label>
          <Select size="small" value={values.status} onValueChange={(v) => setValues((x) => ({ ...x, status: v }))} disabled={!canEdit}>
            <Select.Trigger id={`${prefix}-status`} aria-label="Status">
              <Select.Value />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="active">Active</Select.Item>
              <Select.Item value="paused">Paused (no new orders)</Select.Item>
              <Select.Item value="retired">Retired (customers must be moved)</Select.Item>
            </Select.Content>
          </Select>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${prefix}-notes`} size="small">Notes</Label>
        <Textarea id={`${prefix}-notes`} value={values.notes} onChange={set("notes")} rows={2} disabled={!canEdit} />
      </div>
      {error && (
        <Text size="small" className="text-ui-fg-error" role="alert">
          {error}
        </Text>
      )}
      {canEdit ? (
        <div>
          <Button size="small" variant="secondary" onClick={save} isLoading={busy} disabled={!values.title.trim() || !values.carrier.trim()}>
            {accountId ? "Save account" : "Add account"}
          </Button>
        </div>
      ) : (
        <Text size="small" className="text-ui-fg-subtle">Only an owner or manager can add or change accounts.</Text>
      )}
    </div>
  )
}

/** Move a customer to another account: explicit, with a typed reason, logged. */
export const ReassignControl = ({ person, accounts, onDone }: { person: PersonView; accounts: AccountLabel[]; onDone: () => void }) => {
  const [open, setOpen] = useState(false)
  const [to, setTo] = useState("")
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!open) {
    return (
      <Button size="small" variant="secondary" onClick={() => setOpen(true)}>
        Move customer
      </Button>
    )
  }
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await shippingRequest<{ links?: string }>("/reassign", { person_id: person.person_id, to_account_id: to, reason })
      if (result.links === "needs_repair") toast.warning("Customer moved. Their account links still need repair.")
      else toast.success("Customer moved. Their next orders suggest the new account.")
      setOpen(false)
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const fieldId = `move-${person.person_id}`
  return (
    <div className="flex min-w-64 flex-col gap-2">
      <AccountSelect id={`${fieldId}-to`} label="Move to" accounts={accounts} value={to} onChange={setTo} />
      <Label htmlFor={`${fieldId}-reason`} size="small">Reason (logged)</Label>
      <Input id={`${fieldId}-reason`} size="small" value={reason} onChange={(e) => setReason(e.target.value)} />
      {error && (
        <Text size="small" className="text-ui-fg-error" role="alert">
          {error}
        </Text>
      )}
      <div className="flex gap-2">
        <Button size="small" variant="secondary" onClick={submit} isLoading={busy} disabled={!to || reason.trim().length < 8}>
          Move
        </Button>
        <Button size="small" variant="transparent" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

/** People (customers, guests grouped by email/phone/address) with their accounts, orders and an optional move action. */
export const PeopleTable = ({ people, accounts, canMove, onChanged, emptyText }: { people: PersonView[]; accounts: AccountLabel[]; canMove: boolean; onChanged: () => void; emptyText: string }) => {
  if (!people.length) return <Text size="small" className="text-ui-fg-subtle">{emptyText}</Text>
  return (
    <div className="overflow-x-auto">
      <Table>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Customer</Table.HeaderCell>
            <Table.HeaderCell>Accounts used</Table.HeaderCell>
            <Table.HeaderCell>Orders</Table.HeaderCell>
            <Table.HeaderCell>Matched by</Table.HeaderCell>
            {canMove && <Table.HeaderCell>Action</Table.HeaderCell>}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {people.map((p) => (
            <Table.Row key={p.person_id} className="align-top">
              <Table.Cell className="py-2">
                <div className="flex flex-col gap-1">
                  {p.customer_ids.length ? (
                    p.customer_ids.map((id) => (
                      <Link key={id} to={`/customers/${id}`} className={`${SHIPPING_TARGET_LINK} txt-compact-small`}>
                        {id}
                      </Link>
                    ))
                  ) : (
                    <Text size="small">Guest (no account)</Text>
                  )}
                  {p.mixed && <MixedBadge />}
                </div>
              </Table.Cell>
              <Table.Cell className="py-2">
                <ul className="flex flex-col gap-1">
                  {p.accounts.map((h) => (
                    <li key={h.account_id}>
                      <Text size="small">
                        <Link to={`/shipping-accounts/${h.account_id}`} className={SHIPPING_LINK}>
                          {accountLabel(h.account)}
                        </Link>{" "}
                        {h.orders} order{h.orders === 1 ? "" : "s"}, {day(h.first_at)} to {day(h.last_at)}
                      </Text>
                    </li>
                  ))}
                </ul>
              </Table.Cell>
              <Table.Cell className="py-2">
                <div className="flex flex-wrap gap-x-2">
                  {p.orders.slice(0, 8).map((o) => (
                    <Link key={o.order_id} to={`/orders/${o.order_id}`} className={`${SHIPPING_TARGET_LINK} txt-compact-small`}>
                      {orderLabel(o)}
                    </Link>
                  ))}
                  {p.order_count > 8 && <Text size="small">+{p.order_count - 8} more</Text>}
                </div>
              </Table.Cell>
              <Table.Cell className="py-2">
                <Text size="small">{p.match_kinds.join(", ")}</Text>
              </Table.Cell>
              {canMove && (
                <Table.Cell className="py-2">
                  <ReassignControl person={p} accounts={accounts} onDone={onChanged} />
                </Table.Cell>
              )}
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    </div>
  )
}

export type { AccountSummary }

/**
 * Shown when a saved assignment or move has links (order -> account, customer -> accounts) that did not catch up.
 * The saved rows are right; Repair re-derives the links from them and is safe to run any number of times.
 */
export const LinksPendingAlert = ({ count, orderId, canRepair, onDone }: { count: number; orderId?: string; canRepair: boolean; onDone: () => void }) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (count <= 0) return null
  const repair = async () => {
    setBusy(true)
    setError(null)
    try {
      await shippingRequest("/repair-links", orderId ? { order_id: orderId } : {})
      toast.success("Links repaired")
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Alert variant="warning" className="flex flex-col gap-2">
      <Text size="small">
        {orderId ? "This order's" : count === 1 ? "1 saved change has" : `${count} saved changes have`}
        {orderId ? " account links need repair." : " account links that need repair."} The saved assignment is right; the links shown on order and customer pages have not caught up.
        {canRepair ? "" : " Ask a manager or a packer to repair them."}
      </Text>
      {error && <Text size="small" className="text-ui-fg-error">{error}</Text>}
      {canRepair && (
        <div>
          <Button size="small" variant="secondary" onClick={repair} isLoading={busy}>
            Repair links
          </Button>
        </div>
      )}
    </Alert>
  )
}

/**
 * A failed read: the reason and a Retry action. Screens show their empty-state claims ("No mixed customers...") only after
 * a successful read, never in place of a failed one (review shipping-accounts-6 finding 2).
 */
export const LoadError = ({ what, error, onRetry, retrying }: { what: string; error: unknown; onRetry: () => void; retrying?: boolean }) => (
  <Alert variant="error">
    <div className="flex flex-col gap-2">
      <span>
        Could not load {what}. {(error as Error | null)?.message ?? ""}
      </span>
      {!isRefusal(error) && (
        <div>
          <Button size="small" variant="secondary" type="button" onClick={onRetry} isLoading={retrying}>
            Retry
          </Button>
        </div>
      )}
    </div>
  </Alert>
)
