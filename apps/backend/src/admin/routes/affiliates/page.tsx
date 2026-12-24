import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { UserGroup } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  Drawer,
  Heading,
  Input,
  Label,
  Select,
  Switch,
  Table,
  Text,
  Textarea,
  toast,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import {
  createAffiliate,
  listAffiliates,
  money,
  saveSettings,
  STATUS_COLOR,
  type Settings,
} from "./affiliate-api"

const Stat = ({ label, value, hint }: { label: string; value: string; hint?: string }) => (
  <div className="flex flex-col gap-y-1 px-6 py-4">
    <Text size="small" className="text-ui-fg-subtle">
      {label}
    </Text>
    <Text size="xlarge" weight="plus">
      {value}
    </Text>
    {hint ? (
      <Text size="xsmall" className="text-ui-fg-muted">
        {hint}
      </Text>
    ) : null}
  </div>
)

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

const SettingsPanel = ({ settings }: { settings: Settings }) => {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState(settings)
  useEffect(() => setDraft(settings), [settings])
  const save = useMutation({
    mutationFn: () => saveSettings(draft),
    onSuccess: () => {
      toast.success("Defaults saved")
      queryClient.invalidateQueries({ queryKey: ["affiliates"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const num = (key: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setDraft({ ...draft, [key]: e.target.value === "" ? 0 : Number(e.target.value) })
  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Program defaults</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          These are the defaults the owner should confirm (docs/owner-decisions.md). A referral keeps the rate it was placed
          with; changing a default affects new orders only.
        </Text>
      </div>
      <div className="grid grid-cols-1 gap-6 px-6 py-4 md:grid-cols-2">
        <Field label="Default commission (%)" hint="Of the item subtotal after discounts. Shipping and tax are excluded.">
          <Input type="number" step="0.5" min="0" max="100" value={draft.default_rate_percent} onChange={num("default_rate_percent")} />
        </Field>
        <Field label="Attribution window (days)" hint="How long a click counts. The last click wins.">
          <Input type="number" min="1" max="365" value={draft.attribution_window_days} onChange={num("attribution_window_days")} />
        </Field>
        <Field label="Hold period (days)" hint="After the order is paid, before a commission can be paid out (refund window).">
          <Input type="number" min="0" max="365" value={draft.hold_days} onChange={num("hold_days")} />
        </Field>
        <div className="flex flex-col gap-y-4">
          <div className="flex items-center gap-x-3">
            <Switch checked={draft.program_enabled} onCheckedChange={(v) => setDraft({ ...draft, program_enabled: v })} />
            <Text size="small">Program on (off: no new attribution or referrals)</Text>
          </div>
          <div className="flex items-center gap-x-3">
            <Switch checked={draft.accept_applications} onCheckedChange={(v) => setDraft({ ...draft, accept_applications: v })} />
            <Text size="small">Accept applications from the storefront form</Text>
          </div>
          <div className="flex items-center gap-x-3">
            <Switch checked={draft.allow_checkout_code} onCheckedChange={(v) => setDraft({ ...draft, allow_checkout_code: v })} />
            <Text size="small">Allow typing a referral code at checkout</Text>
          </div>
        </div>
      </div>
      <div className="flex justify-end px-6 py-4">
        <Button size="small" onClick={() => save.mutate()} isLoading={save.isPending}>
          Save defaults
        </Button>
      </div>
    </Container>
  )
}

const CreateDrawer = ({ open, onClose, defaultRate }: { open: boolean; onClose: () => void; defaultRate: number }) => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const empty = { name: "", email: "", code: "", customer_id: "", rate: "", payout_method: "", payout_details: "", notes: "", promotion_code: "" }
  const [form, setForm] = useState(empty)
  const set = (key: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [key]: e.target.value })
  const create = useMutation({
    mutationFn: () =>
      createAffiliate({
        name: form.name,
        email: form.email,
        status: "active",
        ...(form.code ? { code: form.code } : {}),
        ...(form.customer_id ? { customer_id: form.customer_id } : {}),
        ...(form.rate !== "" ? { commission_rate_percent: Number(form.rate) } : {}),
        ...(form.payout_method ? { payout_method: form.payout_method } : {}),
        ...(form.payout_details ? { payout_details: form.payout_details } : {}),
        ...(form.notes ? { notes: form.notes } : {}),
        ...(form.promotion_code ? { promotion_code: form.promotion_code } : {}),
      }),
    onSuccess: ({ affiliate }) => {
      toast.success("Affiliate created")
      queryClient.invalidateQueries({ queryKey: ["affiliates"] })
      setForm(empty)
      onClose()
      navigate(`/affiliates/${affiliate.id}`)
    },
    onError: (e: Error) => toast.error(e.message),
  })
  return (
    <Drawer open={open} onOpenChange={(o) => !o && onClose()}>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>New affiliate</Drawer.Title>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4 overflow-y-auto">
          <Field label="Name">
            <Input value={form.name} onChange={set("name")} />
          </Field>
          <Field label="Contact email">
            <Input type="email" value={form.email} onChange={set("email")} />
          </Field>
          <Field label="Referral code (optional)" hint="3 to 32 letters, digits, - or _. Not case-sensitive. A random one is made if empty.">
            <Input value={form.code} onChange={set("code")} />
          </Field>
          <Field label="Linked customer id (optional)" hint="Lets that customer see the affiliate dashboard in their account. A customer can be linked to one affiliate.">
            <Input value={form.customer_id} onChange={set("customer_id")} placeholder="cus_..." />
          </Field>
          <Field label={`Commission override (%)`} hint={`Empty = the default (${defaultRate}%).`}>
            <Input type="number" step="0.5" min="0" max="100" value={form.rate} onChange={set("rate")} />
          </Field>
          <Field label="Payout method" hint="Free text for staff, e.g. Cash App, bank transfer.">
            <Input value={form.payout_method} onChange={set("payout_method")} />
          </Field>
          <Field label="Payout details" hint="Staff only: handle, account, address.">
            <Textarea value={form.payout_details} onChange={set("payout_details")} />
          </Field>
          <Field label="Medusa promotion code (optional)" hint="Only way a referral can change a price: this existing promotion is applied to carts that arrive through the code.">
            <Input value={form.promotion_code} onChange={set("promotion_code")} />
          </Field>
          <Field label="Notes">
            <Textarea value={form.notes} onChange={set("notes")} />
          </Field>
        </Drawer.Body>
        <Drawer.Footer>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => create.mutate()} isLoading={create.isPending} disabled={!form.name || !form.email}>
            Create
          </Button>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}

const PAGE = 50

const AffiliatesPage = () => {
  const [q, setQ] = useState("")
  const [status, setStatus] = useState("")
  const [offset, setOffset] = useState(0)
  const [creating, setCreating] = useState(false)
  const { data, isLoading, error } = useQuery({
    queryKey: ["affiliates", q, status, offset],
    queryFn: () => listAffiliates({ q, status, offset, limit: PAGE }),
  })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (data?.affiliates.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, data?.affiliates.length, data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [data?.affiliates.length, data?.count, offset])
  // A new search or status filter starts again at the first page.
  useEffect(() => setOffset(0), [q, status])
  const t = data?.totals

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="divide-y p-0">
        <div className="flex flex-wrap items-start justify-between gap-4 px-6 py-4">
          <div className="flex flex-col gap-y-1">
            <Heading level="h1">Affiliates</Heading>
            <Text size="small" className="text-ui-fg-subtle max-w-2xl">
              Referral partners and their commissions. Nothing is paid automatically: you record each payout by hand.
              {data?.pending_applications ? ` ${data.pending_applications} application(s) wait for approval.` : ""}
            </Text>
          </div>
          <div className="flex gap-x-2">
            <Button size="small" variant="secondary" asChild>
              <a href="/admin/affiliates/export/commissions.csv">Commissions CSV</a>
            </Button>
            <Button size="small" variant="secondary" asChild>
              <a href="/admin/affiliates/export/payouts.csv">Payouts CSV</a>
            </Button>
            <Button size="small" onClick={() => setCreating(true)}>
              New affiliate
            </Button>
          </div>
        </div>
        {t ? (
          <div className="grid grid-cols-2 md:grid-cols-4">
            <Stat label="Pending" value={money(t.pending)} hint="Unpaid orders or inside the hold period" />
            <Stat label="Approved" value={money(t.approved)} hint="Ready to pay out" />
            <Stat label="Paid out" value={money(t.paid)} />
            <Stat label="Owed now" value={money(t.balance)} hint="Pending + approved - clawbacks" />
          </div>
        ) : null}
        <div className="flex flex-wrap gap-3 px-6 py-3">
          <Input className="max-w-xs" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="w-44">
            <Select value={status || "all"} onValueChange={(v) => setStatus(v === "all" ? "" : v)}>
              <Select.Trigger>
                <Select.Value placeholder="Status" />
              </Select.Trigger>
              <Select.Content>
                {["all", "pending", "active", "paused", "rejected"].map((s) => (
                  <Select.Item key={s} value={s}>
                    {s === "all" ? "All statuses" : s}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
        </div>
        {error ? (
          <div className="px-6 py-4">
            <Text className="text-ui-fg-error">{(error as Error).message}</Text>
          </div>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Affiliate</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell>Codes</Table.HeaderCell>
                <Table.HeaderCell>Clicks</Table.HeaderCell>
                <Table.HeaderCell>Orders</Table.HeaderCell>
                <Table.HeaderCell>Pending</Table.HeaderCell>
                <Table.HeaderCell>Approved</Table.HeaderCell>
                <Table.HeaderCell>Paid</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {(data?.affiliates ?? []).map((a) => (
                <Table.Row key={a.id}>
                  <Table.Cell>
                    <Link to={`/affiliates/${a.id}`} className="text-ui-fg-interactive font-medium">
                      {a.name}
                    </Link>
                    <div className="text-ui-fg-subtle text-xs">
                      {a.email}
                      {a.source === "application" ? " · applied online" : ""}
                    </div>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={STATUS_COLOR[a.status]}>
                      {a.status}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <span className="font-mono text-xs">{a.codes.join(", ") || "-"}</span>
                  </Table.Cell>
                  <Table.Cell>{a.clicks}</Table.Cell>
                  <Table.Cell>{a.totals.referral_count}</Table.Cell>
                  <Table.Cell>{money(a.totals.pending)}</Table.Cell>
                  <Table.Cell>{money(a.totals.approved)}</Table.Cell>
                  <Table.Cell>{money(a.totals.paid)}</Table.Cell>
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
        {!error && (isLoading || !data?.affiliates.length) ? (
          <div className="px-6 py-6">
            <Text size="small" className="text-ui-fg-subtle">
              {isLoading ? "Loading..." : "No affiliates yet. Create one, or wait for applications from the storefront."}
            </Text>
          </div>
        ) : null}
      </Container>

      {data ? <SettingsPanel settings={data.settings} /> : null}
      <CreateDrawer open={creating} onClose={() => setCreating(false)} defaultRate={data?.settings.default_rate_percent ?? 10} />
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Affiliates",
  icon: UserGroup,
  nested: "/promotions",
  rank: 3,
})

export default AffiliatesPage
