import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminProduct, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Button, Container, Heading, Input, Label, Select, Text, toast } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"
import { newIdempotencyKey } from "../components/lab-data/coa-api"
import { SizeEditor } from "../components/costs/size-editor"
import { ApiError, getProductCosts, makeUnits, unitDollars, type ProductCostsResponse } from "../lib/costs-api"
import { dateTime, money } from "../lib/inventory-api"

// Cost and margin for each size of this product (staff only). Hidden for roles without costs.view (the server answers 403).
const MakeUnits = ({ data, onSaved }: { data: ProductCostsResponse; onSaved: () => void }) => {
  const poolItems = [...new Map(data.sizes.flatMap((s) => s.items).filter((i) => i.stock_unit !== "half_gram").map((i) => [i.inventory_item_id, i])).values()]
  const [open, setOpen] = useState(false)
  const [pool, setPool] = useState(poolItems[0]?.inventory_item_id ?? "")
  const [bulk, setBulk] = useState(data.sizes.find((s) => s.profile.bulk_inventory_item_id)?.profile.bulk_inventory_item_id ?? "")
  const [quantity, setQuantity] = useState("")
  const [grams, setGrams] = useState("")
  const [labour, setLabour] = useState("")
  const [picked, setPicked] = useState<Array<{ material_id: string; quantity: number }>>(data.sizes.find((s) => s.profile.materials.length)?.profile.materials ?? [])
  const [busy, setBusy] = useState(false)
  // Kept until an answer says that the units were made, so a press after a lost answer cannot make them twice.
  const attempt = useRef<{ id: string; content: string } | null>(null)
  if (poolItems.length === 0) return null
  const run = async () => {
    setBusy(true)
    try {
      const body = { pool_inventory_item_id: pool, bulk_inventory_item_id: bulk, quantity: Number(quantity), bulk_grams_per_unit: Number(grams), materials: picked, labour: labour.trim() || null }
      const content = JSON.stringify(body)
      if (attempt.current?.content !== content) attempt.current = { id: newIdempotencyKey("make"), content }
      const r = await makeUnits({ request_id: attempt.current.id, ...body })
      attempt.current = null
      if (r.repeated) toast.info(`These ${r.quantity} units had already been made. Nothing was added now.`)
      else toast.success(`Made ${r.quantity} units at ${money(r.per_unit_cents)} each`)
      setOpen(false)
      setQuantity("")
      onSaved()
    } catch (e) {
      // A plain refusal made nothing, so the next press is a new one.
      if (e instanceof ApiError && e.status === 400) attempt.current = null
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-2 px-6 py-3">
      <div><Button size="small" variant="secondary" onClick={() => setOpen(!open)}>{open ? "Close" : "Make units from bulk"}</Button></div>
      {open && (
        <div className="flex flex-col gap-3 rounded-lg border border-ui-border-base p-3">
          <Text size="xsmall" className="text-ui-fg-subtle">Takes grams x quantity out of the bulk pool and adds finished units to this product's stock, carrying the bulk cost, materials and labour into its average cost. It can be undone from the Stock history page's restock undo while the stock is untouched.</Text>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <Label size="small">Finished units go into</Label>
              <Select value={pool} onValueChange={setPool}><Select.Trigger aria-label="Pack pool" className="w-52"><Select.Value /></Select.Trigger><Select.Content>{poolItems.map((p) => <Select.Item key={p.inventory_item_id} value={p.inventory_item_id}>{p.sku ?? p.inventory_item_id}</Select.Item>)}</Select.Content></Select>
            </div>
            <div>
              <Label size="small">Made from bulk</Label>
              <Select value={bulk} onValueChange={setBulk}><Select.Trigger aria-label="Bulk pool" className="w-52"><Select.Value placeholder="Choose" /></Select.Trigger><Select.Content>{data.bulk_items.map((b) => <Select.Item key={b.inventory_item_id} value={b.inventory_item_id}>{b.sku ?? b.title}</Select.Item>)}</Select.Content></Select>
            </div>
            <div><Label size="small" htmlFor="mu-q">Units made</Label><Input id="mu-q" className="w-24" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div>
            <div><Label size="small" htmlFor="mu-g">Grams per unit</Label><Input id="mu-g" className="w-24" inputMode="decimal" value={grams} onChange={(e) => setGrams(e.target.value)} /></div>
            <div><Label size="small" htmlFor="mu-l">Labour per unit $</Label><Input id="mu-l" className="w-24" inputMode="decimal" value={labour} onChange={(e) => setLabour(e.target.value)} /></div>
          </div>
          <div className="flex flex-wrap gap-2">
            {data.materials.filter((m) => m.active).map((m) => {
              const on = picked.some((p) => p.material_id === m.id)
              return <Button key={m.id} size="small" variant={on ? "primary" : "secondary"} onClick={() => setPicked(on ? picked.filter((p) => p.material_id !== m.id) : [...picked, { material_id: m.id, quantity: 1 }])}>{m.name} ({unitDollars(m.unit_micro)})</Button>
            })}
          </div>
          <div><Button size="small" isLoading={busy} disabled={!pool || !bulk || !Number(quantity) || !Number(grams)} onClick={run}>Make units</Button></div>
        </div>
      )}
    </div>
  )
}

const ProductCostsWidget = ({ data: product }: DetailWidgetProps<AdminProduct>) => {
  const queryClient = useQueryClient()
  const { data, error, isLoading } = useQuery({ queryKey: ["product-costs", product.id], queryFn: () => getProductCosts(product.id), retry: false })
  if (error instanceof ApiError && (error.status === 403 || error.status === 401)) return null
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["product-costs", product.id] })
  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-2"><Heading level="h2">Cost and margin</Heading><Badge size="2xsmall" color="grey">staff only</Badge></div>
      </div>
      {isLoading && <Text size="small" className="px-6 py-4 text-ui-fg-subtle">Loading...</Text>}
      {error && !(error instanceof ApiError && error.status === 403) && <Text size="small" className="px-6 py-4 text-ui-fg-error">{(error as Error).message}</Text>}
      {data && data.sizes.length === 0 && <Text size="small" className="px-6 py-4 text-ui-fg-subtle">This product has no sizes.</Text>}
      {data?.sizes.map((size) => <SizeEditor key={size.variant_id} size={size} materials={data.materials} bulkItems={data.bulk_items} onSaved={refresh} />)}
      {data && <MakeUnits data={data} onSaved={refresh} />}
      {data?.receipts?.map((r) => (
        <div key={r.inventory_item_id} className="px-6 py-3">
          <Text size="xsmall" weight="plus">Recent receipts</Text>
          {r.receipts.map((x) => (
            <Text key={x.id} size="xsmall" className="text-ui-fg-subtle">
              {dateTime(x.created_at)}: {x.kind === "undo" ? "undone, " : ""}{x.units} units, {x.costed ? money(Math.round(x.total_micro / 1_000_000)) : "cost unknown"}{x.supplier ? `, ${x.supplier}` : ""}
            </Text>
          ))}
        </div>
      ))}
    </Container>
  )
}

export const config = defineWidgetConfig({ zone: "product.details.after" })

export default ProductCostsWidget
