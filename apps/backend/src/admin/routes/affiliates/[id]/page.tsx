import {
  Badge,
  Button,
  Checkbox,
  Container,
  Drawer,
  Heading,
  Input,
  Label,
  Select,
  Table,
  Text,
  Textarea,
  toast,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link, useParams } from "react-router-dom"
import {
  addCode,
  formatDate,
  getAffiliate,
  money,
  reasonLabel,
  withholdReferral,
  recordPayout,
  REFERRAL_STATUS_LABEL,
  STATUS_COLOR,
  updateAffiliate,
  updateCode,
  type Detail,
} from "../affiliate-api"

const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <div className="flex flex-col gap-y-1">
    <Label size="small" weight="plus">
      {label}
    </Label>
    {children}
    {hint ? (
      <Text size="xsmall" className="text-ui-fg-subtle">
        {hint}
      </Text>
    ) : null}
  </div>
)

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="flex flex-col gap-y-1 px-6 py-4">
    <Text size="small" className="text-ui-fg-subtle">
      {label}
    </Text>
    <Text size="xlarge" weight="plus">
      {value}
    </Text>
  </div>
)

const Profile = ({ detail }: { detail: Detail }) => {
  const queryClient = useQueryClient()
  const a = detail.affiliate
  const initial = {
    name: a.name,
    email: a.email,
    status: a.status,
    customer_id: a.customer_id ?? "",
    rate: a.commission_rate_percent === null ? "" : String(a.commission_rate_percent),
    payout_method: a.payout_method ?? "",
    payout_details: a.payout_details ?? "",
    notes: a.notes ?? "",
  }
  const [form, setForm] = useState(initial)
  useEffect(() => setForm(initial), [JSON.stringify(initial)])
  const set = (key: keyof typeof initial) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [key]: e.target.value })
  const save = useMutation({
    mutationFn: () =>
      updateAffiliate(a.id, {
        name: form.name,
        email: form.email,
        status: form.status,
        customer_id: form.customer_id.trim() || null,
        commission_rate_percent: form.rate.trim() === "" ? null : Number(form.rate),
        payout_method: form.payout_method.trim() || null,
        payout_details: form.payout_details.trim() || null,
        notes: form.notes.trim() || null,
      }),
    onSuccess: () => {
      toast.success("Saved")
      queryClient.invalidateQueries({ queryKey: ["affiliate", a.id] })
      queryClient.invalidateQueries({ queryKey: ["affiliates"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const setStatus = useMutation({
    mutationFn: (status: string) => updateAffiliate(a.id, { status }),
    onSuccess: () => {
      toast.success("Updated")
      queryClient.invalidateQueries({ queryKey: ["affiliate", a.id] })
      queryClient.invalidateQueries({ queryKey: ["affiliates"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  return (
    <Container className="divide-y p-0">
      <div className="flex items-start justify-between px-6 py-4">
        <div>
          <Heading level="h2">Profile</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            {a.source === "application" ? "Applied online" : "Created by staff"}
            {a.terms_accepted_at ? `, accepted the terms on ${formatDate(a.terms_accepted_at)}` : ""}. Effective rate{" "}
            {a.effective_rate_percent}% ({a.commission_rate_percent === null ? "program default" : "override"}).
          </Text>
        </div>
        <Badge color={STATUS_COLOR[a.status]}>{a.status}</Badge>
      </div>
      {a.status === "pending" ? (
        <div className="bg-ui-bg-subtle flex flex-wrap items-center justify-between gap-3 px-6 py-3">
          <Text size="small">
            This is an application. It earns nothing until you approve it.
            {a.applicant_website ? ` Website or social: ${a.applicant_website}.` : ""}
          </Text>
          <div className="flex gap-x-2">
            <Button size="small" onClick={() => setStatus.mutate("active")} isLoading={setStatus.isPending}>
              Approve
            </Button>
            <Button size="small" variant="secondary" onClick={() => setStatus.mutate("rejected")} isLoading={setStatus.isPending}>
              Reject
            </Button>
          </div>
        </div>
      ) : null}
      {a.applicant_message ? (
        <div className="px-6 py-3">
          <Text size="small" weight="plus">
            Applicant message
          </Text>
          <Text size="small" className="text-ui-fg-subtle whitespace-pre-wrap">
            {a.applicant_message}
          </Text>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-4 px-6 py-4 md:grid-cols-2">
        <Field label="Name">
          <Input value={form.name} onChange={set("name")} />
        </Field>
        <Field label="Contact email">
          <Input value={form.email} onChange={set("email")} />
        </Field>
        <Field label="Status" hint="Only active affiliates earn. Pausing stops new referrals; existing ones keep their commission.">
          <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v as typeof form.status })}>
            <Select.Trigger>
              <Select.Value />
            </Select.Trigger>
            <Select.Content>
              {["pending", "active", "paused", "rejected"].map((s) => (
                <Select.Item key={s} value={s}>
                  {s}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </Field>
        <Field label="Commission override (%)" hint={`Empty = the program default (${detail.settings.default_rate_percent}%). Applies to new orders only.`}>
          <Input type="number" step="0.5" min="0" max="100" value={form.rate} onChange={set("rate")} />
        </Field>
        <Field
          label="Linked customer id"
          hint={a.customer_email ? `Account: ${a.customer_email}. This customer sees the affiliate dashboard in their account.` : "Empty = no storefront dashboard."}
        >
          <Input value={form.customer_id} onChange={set("customer_id")} placeholder="cus_..." />
        </Field>
        <Field label="Payout method" hint="Free text for staff.">
          <Input value={form.payout_method} onChange={set("payout_method")} />
        </Field>
        <Field label="Payout details" hint="Staff only. Never shown to the affiliate.">
          <Textarea value={form.payout_details} onChange={set("payout_details")} />
        </Field>
        <Field label="Notes" hint="Staff only.">
          <Textarea value={form.notes} onChange={set("notes")} />
        </Field>
      </div>
      <div className="flex justify-end px-6 py-4">
        <Button size="small" onClick={() => save.mutate()} isLoading={save.isPending}>
          Save
        </Button>
      </div>
    </Container>
  )
}

const Codes = ({ detail }: { detail: Detail }) => {
  const queryClient = useQueryClient()
  const [code, setCode] = useState("")
  const [promo, setPromo] = useState("")
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["affiliate", detail.affiliate.id] })
  const add = useMutation({
    mutationFn: () => addCode(detail.affiliate.id, { ...(code ? { code } : {}), ...(promo ? { promotion_code: promo } : {}) }),
    onSuccess: () => {
      setCode("")
      setPromo("")
      toast.success("Code added")
      refresh()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const toggle = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) => updateCode(detail.affiliate.id, id, { active }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  })
  const setPromotion = async (id: string, current: string | null) => {
    const next = window.prompt("Medusa promotion code to apply for this referral code (empty to remove)", current ?? "")
    if (next === null) return
    try {
      await updateCode(detail.affiliate.id, id, { promotion_code: next.trim() || null })
      refresh()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Referral codes</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          A referral changes no price. Only a Medusa promotion attached to a code does, and only while that promotion is active.
        </Text>
      </div>
      <Table>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Code</Table.HeaderCell>
            <Table.HeaderCell>Link</Table.HeaderCell>
            <Table.HeaderCell>Clicks</Table.HeaderCell>
            <Table.HeaderCell>Promotion</Table.HeaderCell>
            <Table.HeaderCell>Active</Table.HeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {detail.codes.map((c) => (
            <Table.Row key={c.id}>
              <Table.Cell>
                <span className="font-mono font-medium">{c.code}</span>
              </Table.Cell>
              <Table.Cell>
                <button className="text-ui-fg-interactive text-xs underline" onClick={() => navigator.clipboard?.writeText(c.link).then(() => toast.success("Link copied"))}>
                  {c.link}
                </button>
              </Table.Cell>
              <Table.Cell>{c.clicks}</Table.Cell>
              <Table.Cell>
                <button className="text-ui-fg-interactive text-xs underline" onClick={() => setPromotion(c.id, c.promotion_code)}>
                  {c.promotion_code ?? "none (set)"}
                </button>
              </Table.Cell>
              <Table.Cell>
                <Checkbox checked={c.active} onCheckedChange={(v) => toggle.mutate({ id: c.id, active: v === true })} />
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
      <div className="flex flex-wrap items-end gap-3 px-6 py-4">
        <Field label="New code" hint="Empty = random. Not case-sensitive.">
          <Input value={code} onChange={(e) => setCode(e.target.value)} className="w-48" />
        </Field>
        <Field label="Promotion code (optional)">
          <Input value={promo} onChange={(e) => setPromo(e.target.value)} className="w-48" />
        </Field>
        <Button size="small" variant="secondary" onClick={() => add.mutate()} isLoading={add.isPending}>
          Add code
        </Button>
      </div>
    </Container>
  )
}

const PayoutDrawer = ({
  detail,
  selected,
  open,
  onClose,
}: {
  detail: Detail
  selected: string[]
  open: boolean
  onClose: () => void
}) => {
  const queryClient = useQueryClient()
  const selectedTotal = detail.referrals.filter((r) => selected.includes(r.id)).reduce((s, r) => s + Math.round(r.commission_amount * 100), 0) / 100
  // Commission reduced after it was paid out (and not yet netted) comes off this payout.
  const clawback =
    detail.referrals
      .filter((r) => r.status === "paid")
      .reduce(
        (s, r) =>
          s + Math.max(0, Math.round((r.paid_out_amount ?? 0) * 100) - Math.round(r.commission_amount * 100) - Math.round(r.clawback_settled_amount * 100)),
        0
      ) / 100
  const total = Math.round((selectedTotal - clawback) * 100) / 100
  const [method, setMethod] = useState(detail.affiliate.payout_method ?? "")
  const [reference, setReference] = useState("")
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10))
  const [note, setNote] = useState("")
  const [amount, setAmount] = useState("")
  useEffect(() => setAmount(total.toFixed(2)), [total])
  const pay = useMutation({
    mutationFn: () =>
      recordPayout(detail.affiliate.id, {
        referral_ids: selected,
        method,
        reference: reference || null,
        paid_on: paidOn,
        note: note || null,
        amount: Number(amount),
      }),
    onSuccess: () => {
      toast.success("Payout recorded")
      queryClient.invalidateQueries({ queryKey: ["affiliate", detail.affiliate.id] })
      queryClient.invalidateQueries({ queryKey: ["affiliates"] })
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  return (
    <Drawer open={open} onOpenChange={(o) => !o && onClose()}>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>Record a payout</Drawer.Title>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4">
          <Text size="small" className="text-ui-fg-subtle">
            This only records money you already sent. Nothing is paid from here. {selected.length} commission(s) selected.
            {detail.affiliate.payout_details ? ` Payout details on file: ${detail.affiliate.payout_details}` : ""}
          </Text>
          {clawback > 0 ? (
            <Text size="small" className="text-ui-fg-error">
              Selected commissions {money(selectedTotal)} minus {money(clawback)} clawback (earlier payouts for orders refunded or cancelled since)
              = {money(total)} to send. {total <= 0 ? "The clawback is at least the selection: select more, or wait." : ""}
            </Text>
          ) : null}
          <Field label="Amount sent" hint={`Must equal ${money(total)}${clawback > 0 ? " (selected commissions minus the clawback)" : " (the selected commissions)"}.`}>
            <Input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Method">
            <Input value={method} onChange={(e) => setMethod(e.target.value)} placeholder="Cash App, bank transfer..." />
          </Field>
          <Field label="Reference">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transaction id" />
          </Field>
          <Field label="Date sent">
            <Input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
          </Field>
          <Field label="Note">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </Drawer.Body>
        <Drawer.Footer>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => pay.mutate()} isLoading={pay.isPending} disabled={!method || !selected.length || total <= 0}>
            Record payout
          </Button>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}

const Referrals = ({ detail }: { detail: Detail }) => {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<string[]>([])
  const withhold = async (id: string) => {
    const reason = window.prompt("Why is this commission withheld? (kept in the ledger)")
    if (!reason || reason.trim().length < 3) return
    try {
      await withholdReferral(id, reason.trim())
      toast.success("Commission withheld")
      queryClient.invalidateQueries({ queryKey: ["affiliate", detail.affiliate.id] })
      queryClient.invalidateQueries({ queryKey: ["affiliates"] })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const [paying, setPaying] = useState(false)
  const approved = detail.referrals.filter((r) => r.status === "approved")
  useEffect(() => setSelected((s) => s.filter((id) => approved.some((r) => r.id === id))), [detail.referrals])
  const selectedTotal = detail.referrals.filter((r) => selected.includes(r.id)).reduce((s, r) => s + r.commission_amount, 0)
  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
        <div>
          <Heading level="h2">Referrals</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            A commission is approved once the order is paid in full and the {detail.settings.hold_days}-day hold is over. Select approved ones to record a payout.
          </Text>
        </div>
        <Button size="small" disabled={!selected.length} onClick={() => setPaying(true)}>
          Record payout{selected.length ? ` (${money(selectedTotal)})` : ""}
        </Button>
      </div>
      <Table>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell />
            <Table.HeaderCell>Order</Table.HeaderCell>
            <Table.HeaderCell>Date</Table.HeaderCell>
            <Table.HeaderCell>Code</Table.HeaderCell>
            <Table.HeaderCell>Basis</Table.HeaderCell>
            <Table.HeaderCell>Rate</Table.HeaderCell>
            <Table.HeaderCell>Commission</Table.HeaderCell>
            <Table.HeaderCell>Status</Table.HeaderCell>
            <Table.HeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {detail.referrals.map((r) => (
            <Table.Row key={r.id}>
              <Table.Cell>
                {r.status === "approved" ? (
                  <Checkbox
                    checked={selected.includes(r.id)}
                    onCheckedChange={(v) => setSelected(v === true ? [...selected, r.id] : selected.filter((id) => id !== r.id))}
                  />
                ) : null}
              </Table.Cell>
              <Table.Cell>
                <Link to={`/orders/${r.order_id}`} className="text-ui-fg-interactive">
                  #{r.order_display_id ?? r.order_id}
                </Link>
              </Table.Cell>
              <Table.Cell>{formatDate(r.ordered_at)}</Table.Cell>
              <Table.Cell className="font-mono text-xs">{r.code}</Table.Cell>
              <Table.Cell>{money(r.basis_amount, r.currency_code)}</Table.Cell>
              <Table.Cell>{r.rate_percent}%</Table.Cell>
              <Table.Cell>
                {money(r.commission_amount, r.currency_code)}
                {r.commission_amount !== r.accrued_amount ? (
                  <div className="text-ui-fg-subtle text-xs">of {money(r.accrued_amount, r.currency_code)}</div>
                ) : null}
              </Table.Cell>
              <Table.Cell>
                <Badge size="2xsmall" color={STATUS_COLOR[r.status] ?? "grey"}>
                  {REFERRAL_STATUS_LABEL[r.status] ?? r.status}
                </Badge>
                {r.reason ? <div className="text-ui-fg-subtle text-xs">{reasonLabel(r.reason)}</div> : null}
                {r.status === "pending" && r.eligible_at ? (
                  <div className="text-ui-fg-subtle text-xs">Payable from {formatDate(r.eligible_at)}</div>
                ) : null}
                {r.status === "paid" && r.paid_out_amount !== null && r.commission_amount < r.paid_out_amount - r.clawback_settled_amount ? (
                  <div className="text-ui-fg-error text-xs">
                    Clawback {money(r.paid_out_amount - r.commission_amount - r.clawback_settled_amount, r.currency_code)}
                  </div>
                ) : null}
              </Table.Cell>
              <Table.Cell>
                {r.status === "pending" || r.status === "approved" ? (
                  <Button size="small" variant="secondary" onClick={() => withhold(r.id)}>
                    Withhold
                  </Button>
                ) : null}
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
      {!detail.referrals.length ? (
        <div className="px-6 py-6">
          <Text size="small" className="text-ui-fg-subtle">
            No referred orders yet.
          </Text>
        </div>
      ) : null}
      <PayoutDrawer detail={detail} selected={selected} open={paying} onClose={() => setPaying(false)} />
    </Container>
  )
}

const Ledger = ({ detail }: { detail: Detail }) => (
  <Container className="divide-y p-0">
    <div className="flex items-start justify-between gap-3 px-6 py-4">
      <div>
        <Heading level="h2">Ledger and payouts</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Append-only. A cancellation or refund adds a negative row; nothing is edited or deleted.
        </Text>
      </div>
      <Button size="small" variant="secondary" asChild>
        <a href={`/admin/affiliates/export/commissions.csv?affiliate_id=${detail.affiliate.id}`}>Commissions CSV</a>
      </Button>
    </div>
    <Table>
      <Table.Header>
        <Table.Row>
          <Table.HeaderCell>Date</Table.HeaderCell>
          <Table.HeaderCell>Type</Table.HeaderCell>
          <Table.HeaderCell>Amount</Table.HeaderCell>
          <Table.HeaderCell>Reason</Table.HeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {detail.ledger.map((e) => (
          <Table.Row key={e.id}>
            <Table.Cell>{formatDate(e.created_at)}</Table.Cell>
            <Table.Cell>{e.kind}</Table.Cell>
            <Table.Cell className={e.amount < 0 ? "text-ui-fg-error" : ""}>{money(e.amount)}</Table.Cell>
            <Table.Cell>{e.reason ?? "-"}</Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
    <div className="flex items-start justify-between gap-3 px-6 py-4">
      <Heading level="h3">Payouts</Heading>
      <Button size="small" variant="secondary" asChild>
        <a href={`/admin/affiliates/export/payouts.csv?affiliate_id=${detail.affiliate.id}`}>Payouts CSV</a>
      </Button>
    </div>
    <Table>
      <Table.Header>
        <Table.Row>
          <Table.HeaderCell>Date</Table.HeaderCell>
          <Table.HeaderCell>Amount</Table.HeaderCell>
          <Table.HeaderCell>Method</Table.HeaderCell>
          <Table.HeaderCell>Reference</Table.HeaderCell>
          <Table.HeaderCell>Clawback netted</Table.HeaderCell>
          <Table.HeaderCell>Commissions</Table.HeaderCell>
          <Table.HeaderCell>Recorded by</Table.HeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {detail.payouts.map((p) => (
          <Table.Row key={p.id}>
            <Table.Cell>{formatDate(p.paid_on)}</Table.Cell>
            <Table.Cell>{money(p.amount)}</Table.Cell>
            <Table.Cell>{p.method}</Table.Cell>
            <Table.Cell>{p.reference ?? "-"}</Table.Cell>
            <Table.Cell>{p.clawback_netted > 0 ? money(p.clawback_netted) : "-"}</Table.Cell>
            <Table.Cell>{p.referral_count}</Table.Cell>
            <Table.Cell className="font-mono text-xs">{p.created_by ?? "-"}</Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
    {!detail.payouts.length ? (
      <div className="px-6 py-4">
        <Text size="small" className="text-ui-fg-subtle">
          No payouts recorded.
        </Text>
      </div>
    ) : null}
  </Container>
)

const AffiliateDetailPage = () => {
  const { id } = useParams()
  const { data, error, isLoading } = useQuery({ queryKey: ["affiliate", id], queryFn: () => getAffiliate(id as string), enabled: !!id })
  if (error) {
    return (
      <Container>
        <Text className="text-ui-fg-error">{(error as Error).message}</Text>
      </Container>
    )
  }
  if (isLoading || !data) {
    return (
      <Container>
        <Text size="small">Loading...</Text>
      </Container>
    )
  }
  const t = data.totals
  return (
    <div className="flex flex-col gap-y-3">
      <Container className="divide-y p-0">
        <div className="flex items-center justify-between px-6 py-4">
          <div>
            <Link to="/affiliates" className="text-ui-fg-interactive text-sm">
              Affiliates
            </Link>
            <Heading level="h1">{data.affiliate.name}</Heading>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-5">
          <Stat label="Pending" value={money(t.pending)} />
          <Stat label="Approved" value={money(t.approved)} />
          <Stat label="Paid out" value={money(t.paid)} />
          <Stat label="Clawback due" value={money(t.clawback)} />
          <Stat label="Owed now" value={money(t.balance)} />
        </div>
      </Container>
      <Profile detail={data} />
      <Codes detail={data} />
      <Referrals detail={data} />
      <Ledger detail={data} />
    </div>
  )
}

export default AffiliateDetailPage
