import { defineRouteConfig } from "@medusajs/admin-sdk"
import { CurrencyDollar } from "@medusajs/icons"
import { Alert, Badge, Button, Container, Heading, Input, Label, Select, Table, Text, toast } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ApiError, addDeliveryRule, addOperating, getDeliveryRules, getOperating, removeDeliveryRule, removeOperating } from "../../lib/costs-api"
import { money } from "../../lib/inventory-api"
import { useStaffMe } from "../../lib/staff-api"

const BASES: Array<[string, string]> = [["monthly", "per month"], ["weekly", "per week"], ["hourly", "per hour"], ["yearly", "per year"], ["daily", "per day"], ["percent_of_sales", "% of sales"]]
const today = () => new Date().toISOString().slice(0, 10)

const OperatingCostsPage = () => {
  const queryClient = useQueryClient()
  const me = useStaffMe()
  const op = useQuery({ queryKey: ["operating-costs"], queryFn: getOperating, retry: false })
  const rules = useQuery({ queryKey: ["delivery-rules"], queryFn: getDeliveryRules, retry: false })
  const [form, setForm] = useState({ kind: "va" as "va" | "other", name: "", basis: "monthly", amount: "", hours: "", start: today(), end: "" })
  const [rule, setRule] = useState({ area: "any", option: "any", cost: "" })
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["operating-costs"] })
    queryClient.invalidateQueries({ queryKey: ["delivery-rules"] })
    queryClient.invalidateQueries({ queryKey: ["profit"] })
  }
  const guard = async (job: () => Promise<unknown>, ok: string) => {
    try {
      await job()
      toast.success(ok)
      refresh()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  if (op.error instanceof ApiError && op.error.status === 403) return <Container className="px-6 py-4"><Text size="small">Running costs are visible to the owner, managers and the accountant.</Text></Container>
  const canEdit = me.can("costs.edit")
  const canPay = op.data?.pay_visible === true
  const optionName = (id: string | null) => rules.data?.options.find((o) => o.id === id)?.name ?? id ?? "any"

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <div className="flex items-center gap-2"><Heading level="h1">Operating costs</Heading><Badge size="2xsmall" color="grey">staff only</Badge></div>
        <Text size="small" className="text-ui-fg-subtle">
          Recurring costs of running the store: virtual assistants and staff, software, rent, overhead, card fees. Each is spread evenly over the days it applies and
          taken off profit in the Sales report and Dashboard. Pay is kept here only: it is not attached to any login.
        </Text>
        {op.data && (op.data.total_30_days_cents !== null
          ? <Text size="small" className="mt-1">Running cost over the last 30 days: <strong>{money(op.data.total_30_days_cents)}</strong>.</Text>
          : <Text size="small" className="mt-1">Entries and totals are visible to the owner and accountant only (they include what people are paid). You can add an ordinary running cost.</Text>)}
      </Container>
      {op.error && !(op.error instanceof ApiError && op.error.status === 403) && <Alert variant="error">{(op.error as Error).message}</Alert>}

      <Container className="p-0">
        <div className="px-6 py-4"><Heading level="h2">Running costs</Heading></div>
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Name</Table.HeaderCell>
              <Table.HeaderCell>Kind</Table.HeaderCell>
              <Table.HeaderCell>Pay</Table.HeaderCell>
              <Table.HeaderCell>Per month</Table.HeaderCell>
              <Table.HeaderCell>From</Table.HeaderCell>
              <Table.HeaderCell>To</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {(op.data?.entries ?? []).map((e) => (
              <Table.Row key={e.id}>
                <Table.Cell>{e.name}</Table.Cell>
                <Table.Cell>{e.kind === "va" ? "Person" : "Other"}</Table.Cell>
                <Table.Cell className="tabular-nums">
                  {e.basis === "percent_of_sales" ? `${e.amount / 100}% of sales` : `$${(e.amount / 100_000_000).toLocaleString("en-US", { maximumFractionDigits: 4 })} ${BASES.find((b) => b[0] === e.basis)?.[1]}${e.hours_per_week ? `, ${e.hours_per_week} h/week` : ""}`}
                </Table.Cell>
                <Table.Cell className="tabular-nums">{e.about_per_month_cents === null ? "-" : `about ${money(e.about_per_month_cents)} a month`}</Table.Cell>
                <Table.Cell>{e.start_date}</Table.Cell>
                <Table.Cell>{e.end_date ?? "ongoing"}</Table.Cell>
                <Table.Cell>{canEdit && <Button size="small" variant="transparent" onClick={() => { if (window.confirm(`Remove ${e.name}?`)) guard(() => removeOperating(e.id), "Removed") }}>Remove</Button>}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
        {(op.data?.entries ?? []).length === 0 && <div className="px-6 pb-4"><Text size="small" className="text-ui-fg-subtle">Nothing recorded yet.</Text></div>}
        {canEdit && (
          <div className="flex flex-wrap items-end gap-3 border-t px-6 py-4">
            <div>
              <Label size="small">Kind</Label>
              <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v as "va" | "other", basis: v === "va" && form.basis === "percent_of_sales" ? "monthly" : form.basis })}>
                <Select.Trigger aria-label="Kind" className="w-44"><Select.Value /></Select.Trigger>
                <Select.Content>{canPay && <Select.Item value="va">Person (VA / staff)</Select.Item>}<Select.Item value="other">Other cost</Select.Item></Select.Content>
              </Select>
            </div>
            <div><Label size="small" htmlFor="oc-name">{form.kind === "va" ? "Name or role" : "What for"}</Label><Input id="oc-name" size="small" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div>
              <Label size="small">Paid</Label>
              <Select value={form.basis} onValueChange={(v) => setForm({ ...form, basis: v })}>
                <Select.Trigger aria-label="Pay basis" className="w-36"><Select.Value /></Select.Trigger>
                <Select.Content>{BASES.filter((b) => form.kind !== "va" || b[0] !== "percent_of_sales").map(([k, label]) => <Select.Item key={k} value={k}>{label}</Select.Item>)}</Select.Content>
              </Select>
            </div>
            <div><Label size="small" htmlFor="oc-amt">{form.basis === "percent_of_sales" ? "Percent" : "Amount, dollars"}</Label><Input id="oc-amt" size="small" className="w-28" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></div>
            {form.basis === "hourly" && <div><Label size="small" htmlFor="oc-h">Hours per week</Label><Input id="oc-h" size="small" className="w-24" inputMode="decimal" value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} /></div>}
            <div><Label size="small" htmlFor="oc-s">Start</Label><Input id="oc-s" size="small" type="date" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></div>
            <div><Label size="small" htmlFor="oc-e">End (optional)</Label><Input id="oc-e" size="small" type="date" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></div>
            <Button size="small" disabled={!form.name.trim() || !form.amount.trim()} onClick={() => guard(async () => {
              await addOperating({ kind: form.kind, name: form.name.trim(), basis: form.basis, amount: form.amount, hours_per_week: form.basis === "hourly" ? Number(form.hours) || null : null, start_date: form.start, end_date: form.end || null })
              setForm({ ...form, name: "", amount: "", hours: "", end: "" })
            }, "Saved")}>Add</Button>
          </div>
        )}
      </Container>

      <Container className="p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Delivery costs</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            What getting an order to the customer costs you, separate from the shipping fee the customer pays. The most specific rule wins: area and shipping option, then option, then area, then the default.
            The cost is recorded when the order ships or is delivered. An order with no rule is counted as "delivery cost unknown", never free. Enter the real cost of one order on its page.
          </Text>
        </div>
        <Table>
          <Table.Header><Table.Row><Table.HeaderCell>Area</Table.HeaderCell><Table.HeaderCell>Shipping option</Table.HeaderCell><Table.HeaderCell className="text-right">Cost per order</Table.HeaderCell><Table.HeaderCell /></Table.Row></Table.Header>
          <Table.Body>
            {(rules.data?.rules ?? []).map((r) => (
              <Table.Row key={r.id}>
                <Table.Cell>{r.area ?? "Any area"}</Table.Cell>
                <Table.Cell>{r.option_id ? optionName(r.option_id) : "Any option"}</Table.Cell>
                <Table.Cell className="text-right tabular-nums">{money(r.cost_cents)}</Table.Cell>
                <Table.Cell>{canEdit && <Button size="small" variant="transparent" onClick={() => guard(() => removeDeliveryRule(r.id), "Rule removed")}>Remove</Button>}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
        {canEdit && rules.data && (
          <div className="flex flex-wrap items-end gap-3 border-t px-6 py-4">
            <div>
              <Label size="small">Area</Label>
              <Select value={rule.area} onValueChange={(v) => setRule({ ...rule, area: v })}>
                <Select.Trigger aria-label="Delivery area" className="w-44"><Select.Value /></Select.Trigger>
                <Select.Content><Select.Item value="any">Any area</Select.Item>{rules.data.areas.map((a) => <Select.Item key={a} value={a}>{a}</Select.Item>)}</Select.Content>
              </Select>
            </div>
            <div>
              <Label size="small">Shipping option</Label>
              <Select value={rule.option} onValueChange={(v) => setRule({ ...rule, option: v })}>
                <Select.Trigger aria-label="Shipping option" className="w-52"><Select.Value /></Select.Trigger>
                <Select.Content><Select.Item value="any">Any option</Select.Item>{rules.data.options.map((o) => <Select.Item key={o.id} value={o.id}>{o.name}</Select.Item>)}</Select.Content>
              </Select>
            </div>
            <div><Label size="small" htmlFor="dr-cost">Cost per order, dollars</Label><Input id="dr-cost" size="small" className="w-28" inputMode="decimal" value={rule.cost} onChange={(e) => setRule({ ...rule, cost: e.target.value })} /></div>
            <Button size="small" disabled={!rule.cost.trim()} onClick={() => guard(async () => { await addDeliveryRule({ area: rule.area === "any" ? null : rule.area, option_id: rule.option === "any" ? null : rule.option, cost: rule.cost }); setRule({ ...rule, cost: "" }) }, "Rule saved")}>Save rule</Button>
          </div>
        )}
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({ label: "Operating costs", icon: CurrencyDollar })

export default OperatingCostsPage
