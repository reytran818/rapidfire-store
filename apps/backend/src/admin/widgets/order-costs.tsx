import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Button, Container, Heading, Input, Label, Text, toast } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ApiError, getOrderCosts, setDeliveryOverride } from "../lib/costs-api"
import { money } from "../lib/inventory-api"
import { useStaffMe } from "../lib/staff-api"

// Cost of goods and delivery cost of one order (staff only; hidden when the server answers 403).
const OrderCostsWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const queryClient = useQueryClient()
  const me = useStaffMe()
  const [override, setOverride] = useState("")
  const [busy, setBusy] = useState(false)
  const { data, error } = useQuery({ queryKey: ["order-costs", order.id], queryFn: () => getOrderCosts(order.id), retry: false })
  if (error instanceof ApiError && (error.status === 403 || error.status === 401)) return null
  if (!data) return null
  const save = async (value: string | null) => {
    setBusy(true)
    try {
      await setDeliveryOverride(order.id, value)
      toast.success(value === null ? "Override removed" : "Delivery cost saved")
      setOverride("")
      queryClient.invalidateQueries({ queryKey: ["order-costs", order.id] })
      queryClient.invalidateQueries({ queryKey: ["profit"] })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const d = data.delivery
  return (
    <Container className="divide-y p-0">
      <div className="flex items-center gap-2 px-6 py-4"><Heading level="h2">Cost</Heading><Badge size="2xsmall" color="grey">staff only</Badge></div>
      <div className="flex flex-col gap-1 px-6 py-3">
        {!data.snapshotted
          ? <Text size="small" className="text-ui-fg-subtle">Cost of goods is recorded when the order is paid. Not recorded for this order (not paid yet, or imported from the previous app: cost unknown).</Text>
          : <>
              <Text size="small">Cost of goods: {data.cost_known ? <strong>{money(data.cogs_cents)}</strong> : <>{money(data.cogs_cents)} known, <span className="text-ui-fg-warning">{data.unknown_lines} line(s) with no cost</span></>}</Text>
              {data.lines.map((l) => <Text key={l.line_item_id} size="xsmall" className="text-ui-fg-subtle">{l.quantity} x {l.title}: {l.cost_cents === null ? `cost unknown${l.reason ? ` (${l.reason})` : ""}` : money(l.cost_cents)}{l.returned ? ` (${l.returned} returned)` : ""}{l.supplier ? `, ${l.supplier}` : ""}</Text>)}
            </>}
      </div>
      <div className="flex flex-col gap-2 px-6 py-3">
        <Text size="small">
          Shipping charged {money(data.shipping_charged_cents)}. Delivery cost: {d && d.cost_cents !== null ? <strong>{money(d.cost_cents)}</strong> : <span className="text-ui-fg-warning">unknown</span>}
          {d?.source && d.source !== "none" ? ` (${d.source.replace("_", " + ")})` : ""}
        </Text>
        {me.can("costs.edit") && (
          <div className="flex flex-wrap items-end gap-2">
            <div><Label size="small" htmlFor="od-cost">Actual delivery cost, dollars (courier fee, label or driver pay)</Label><Input id="od-cost" size="small" className="w-32" inputMode="decimal" value={override} onChange={(e) => setOverride(e.target.value)} /></div>
            <Button size="small" isLoading={busy} disabled={!override.trim()} onClick={() => save(override)}>Save</Button>
            {d?.override_cents != null && <Button size="small" variant="secondary" isLoading={busy} onClick={() => save(null)}>Remove override</Button>}
          </div>
        )}
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({ zone: "order.details.after" })

export default OrderCostsWidget
