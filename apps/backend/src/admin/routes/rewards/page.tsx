import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Gift } from "@medusajs/icons"
import { Badge, Button, Container, Heading, Input, Label, Switch, Table, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { RewardsPanel } from "../../lib/rewards-panel"
import { getSettings, getSummary, listAccounts, money, saveSettings, type EarnTier, type RewardsSettings } from "./rewards-api"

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

const Field = ({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: React.ReactNode }) => (
  <div className="flex flex-col gap-y-1">
    <Label size="small" weight="plus" htmlFor={htmlFor}>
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

type Draft = {
  program_enabled: boolean
  earn_tiers: Array<{ from: string; rate: string }>
  earn_multiplier_percent: string
  hold_days: string
  min_redeem_order: string
  max_redeem_percent: string
  min_cash_due: string
}

const toDraft = (s: RewardsSettings): Draft => ({
  program_enabled: s.program_enabled,
  earn_tiers: s.earn_tiers.map((t) => ({ from: String(t.from_cents / 100), rate: String(t.rate_percent) })),
  earn_multiplier_percent: String(s.earn_multiplier_percent),
  hold_days: String(s.hold_days),
  min_redeem_order: String(s.min_redeem_order_cents / 100),
  max_redeem_percent: String(s.max_redeem_percent),
  min_cash_due: String(s.min_cash_due_cents / 100),
})

const SettingsPanel = ({ settings }: { settings: RewardsSettings }) => {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<Draft>(toDraft(settings))
  useEffect(() => setDraft(toDraft(settings)), [settings])
  const save = useMutation({
    mutationFn: () => {
      const tiers: EarnTier[] = draft.earn_tiers.map((t) => ({
        from_cents: Math.round(Number(t.from) * 100),
        rate_percent: Number(t.rate),
      }))
      return saveSettings({
        program_enabled: draft.program_enabled,
        earn_tiers: tiers,
        earn_multiplier_percent: Math.round(Number(draft.earn_multiplier_percent)),
        hold_days: Math.round(Number(draft.hold_days)),
        min_redeem_order_cents: Math.round(Number(draft.min_redeem_order) * 100),
        max_redeem_percent: Math.round(Number(draft.max_redeem_percent)),
        min_cash_due_cents: Math.round(Number(draft.min_cash_due) * 100),
      })
    },
    onSuccess: () => {
      toast.success("Rewards settings saved")
      queryClient.invalidateQueries({ queryKey: ["rewards-settings"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const set = (key: keyof Omit<Draft, "program_enabled" | "earn_tiers">) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setDraft({ ...draft, [key]: e.target.value })
  const setTier = (i: number, patch: Partial<{ from: string; rate: string }>) =>
    setDraft({ ...draft, earn_tiers: draft.earn_tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)) })

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Programme settings</Heading>
        <Text size="small" className="text-ui-fg-subtle max-w-3xl">
          The defaults are the old app's rules and are UNCONFIRMED: the programme stays off until the owner approves them (docs/owner-decisions.md).
          Customers always see their balance; cash back is earned and credit is spent only while the programme is on. Switching it on earns on
          orders paid from that moment, never on older ones.
        </Text>
      </div>
      <div className="flex items-center gap-x-3 px-6 py-4">
        <Switch
          id="rewards-enabled"
          checked={draft.program_enabled}
          onCheckedChange={(v) => setDraft({ ...draft, program_enabled: v })}
          aria-label="Rewards programme on"
        />
        <Label htmlFor="rewards-enabled">
          Programme {draft.program_enabled ? "on" : "off"}
          {settings.program_enabled_since ? ` (on since ${new Date(settings.program_enabled_since).toLocaleString()})` : ""}
        </Label>
      </div>
      <div className="flex flex-col gap-y-3 px-6 py-4">
        <Text size="small" weight="plus">
          Cash back rate by item subtotal (after discounts, before store credit)
        </Text>
        {draft.earn_tiers.map((t, i) => (
          <div key={i} className="flex flex-wrap items-end gap-3">
            <div className="w-40">
              <Field label={i === 0 ? "From ($)" : `Tier ${i + 1} from ($)`} htmlFor={`tier-from-${i}`}>
                <Input id={`tier-from-${i}`} type="number" min="0" step="0.01" value={t.from} disabled={i === 0} onChange={(e) => setTier(i, { from: e.target.value })} />
              </Field>
            </div>
            <div className="w-40">
              <Field label="Cash back (%)" htmlFor={`tier-rate-${i}`}>
                <Input id={`tier-rate-${i}`} type="number" min="0" max="100" step="0.1" value={t.rate} onChange={(e) => setTier(i, { rate: e.target.value })} />
              </Field>
            </div>
            {i > 0 ? (
              <Button size="small" variant="secondary" onClick={() => setDraft({ ...draft, earn_tiers: draft.earn_tiers.filter((_, j) => j !== i) })}>
                Remove
              </Button>
            ) : null}
          </div>
        ))}
        <div>
          <Button size="small" variant="secondary" onClick={() => setDraft({ ...draft, earn_tiers: [...draft.earn_tiers, { from: "", rate: "" }] })}>
            Add a tier
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-6 px-6 py-4 md:grid-cols-3">
        <Field
          label="Rate multiplier (%)"
          hint="100 pays the rates above in full. The old app paid non-members 50 (owner decision)."
          htmlFor="rw-mult"
        >
          <Input id="rw-mult" type="number" min="0" max="500" value={draft.earn_multiplier_percent} onChange={set("earn_multiplier_percent")} />
        </Field>
        <Field label="Hold before spendable (days)" hint="After the order is paid. 0 = spendable at once. A refund in this time reduces it." htmlFor="rw-hold">
          <Input id="rw-hold" type="number" min="0" max="365" value={draft.hold_days} onChange={set("hold_days")} />
        </Field>
        <Field label="Minimum order to use credit ($)" hint="Item subtotal after discounts, before shipping. Old app: $50." htmlFor="rw-min">
          <Input id="rw-min" type="number" min="0" step="0.01" value={draft.min_redeem_order} onChange={set("min_redeem_order")} />
        </Field>
        <Field label="Most of an order credit can pay (%)" hint="Of the item subtotal. Shipping is always paid in cash." htmlFor="rw-max">
          <Input id="rw-max" type="number" min="0" max="100" value={draft.max_redeem_percent} onChange={set("max_redeem_percent")} />
        </Field>
        <Field label="Always charge at least ($)" hint="A real payment method always pays this much, so no order is fully free." htmlFor="rw-cash">
          <Input id="rw-cash" type="number" min="0" step="0.01" value={draft.min_cash_due} onChange={set("min_cash_due")} />
        </Field>
      </div>
      <div className="flex justify-end px-6 py-4">
        <Button size="small" onClick={() => save.mutate()} isLoading={save.isPending}>
          Save settings
        </Button>
      </div>
    </Container>
  )
}

const RewardsPage = () => {
  const [q, setQ] = useState("")
  const [selected, setSelected] = useState<string | null>(null)
  const settings = useQuery({ queryKey: ["rewards-settings"], queryFn: getSettings })
  const summary = useQuery({ queryKey: ["rewards-summary"], queryFn: getSummary })
  const accounts = useQuery({ queryKey: ["rewards-accounts", q], queryFn: () => listAccounts({ q, limit: 25 }) })
  const s = summary.data?.summary

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="divide-y p-0">
        <div className="flex items-start justify-between gap-4 px-6 py-4">
          <div className="flex flex-col gap-y-1">
            <Heading level="h1">Rewards</Heading>
            <Text size="small" className="text-ui-fg-subtle max-w-2xl">
              Cash back that customers earn on paid orders and spend as store credit at checkout. Credit already issued is a liability to the customers who hold it.
            </Text>
          </div>
          {settings.data ? (
            <Badge color={settings.data.settings.program_enabled ? "green" : "grey"}>
              {settings.data.settings.program_enabled ? "Programme on" : "Programme off"}
            </Badge>
          ) : null}
        </div>
        {s ? (
          <div className="grid grid-cols-2 md:grid-cols-4">
            <Stat label="Credit held by customers" value={money(s.credit_cents)} hint={`${s.accounts_with_credit} customer(s)`} />
            <Stat label="Set aside on bags" value={money(s.reserved_cents)} hint="Reserved, not yet spent" />
            <Stat label="Pending" value={money(s.pending_cents)} hint="Earned, inside the hold period" />
            <Stat label="Owed back" value={money(s.clawback_cents)} hint={`${s.accounts_in_clawback} customer(s) cannot spend until repaid`} />
          </div>
        ) : null}
      </Container>

      {settings.isLoading ? (
        <Container>
          <Text className="text-ui-fg-subtle">Loading settings...</Text>
        </Container>
      ) : settings.error ? (
        <Container>
          <Text className="text-ui-fg-error">{(settings.error as Error).message}</Text>
        </Container>
      ) : settings.data ? (
        <SettingsPanel settings={settings.data.settings} />
      ) : null}

      <Container className="divide-y p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <Heading level="h2">Customers</Heading>
          <Input className="max-w-xs" aria-label="Search customers" placeholder="Search email or name" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {accounts.error ? (
          <Text className="px-6 py-4 text-ui-fg-error">{(accounts.error as Error).message}</Text>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Customer</Table.HeaderCell>
                <Table.HeaderCell>Balance</Table.HeaderCell>
                <Table.HeaderCell>Owed back</Table.HeaderCell>
                <Table.HeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {(accounts.data?.accounts ?? []).map((a) => (
                <Table.Row key={a.customer_id}>
                  <Table.Cell>
                    <div className="flex flex-col">
                      <span>{a.name ?? a.email ?? a.customer_id}</span>
                      {a.name && a.email ? <span className="text-ui-fg-subtle text-xs">{a.email}</span> : null}
                    </div>
                  </Table.Cell>
                  <Table.Cell>{money(a.store_credit_cents)}</Table.Cell>
                  <Table.Cell>{a.clawback_cents ? money(a.clawback_cents) : "-"}</Table.Cell>
                  <Table.Cell>
                    <Button size="small" variant="secondary" onClick={() => setSelected(a.customer_id === selected ? null : a.customer_id)}>
                      {selected === a.customer_id ? "Close" : "Open ledger"}
                    </Button>
                  </Table.Cell>
                </Table.Row>
              ))}
              {accounts.data && accounts.data.accounts.length === 0 ? (
                <Table.Row>
                  <Table.Cell>No customers found.</Table.Cell>
                  <Table.Cell />
                  <Table.Cell />
                  <Table.Cell />
                </Table.Row>
              ) : null}
            </Table.Body>
          </Table>
        )}
      </Container>

      {selected ? <RewardsPanel customerId={selected} title="Customer ledger" /> : null}
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Rewards",
  icon: Gift,
  nested: "/promotions",
  rank: 2,
})

export default RewardsPage
