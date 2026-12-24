import { Alert, Badge, Button, Input, Label, Select, Text, toast } from "@medusajs/ui"
import { useState } from "react"
import { type BulkItem, type Material, type SizeCost, saveSizeProfile, unitDollars } from "../../lib/costs-api"
import { money } from "../../lib/inventory-api"

const dollarsOf = (micro: number | null) => (micro === null ? "" : String(micro / 100_000_000))

/** One size: how it is made, what it costs, and the form to change that. Changes future unit costs only. */
export const SizeEditor = ({ size, materials, bulkItems, onSaved }: { size: SizeCost; materials: Material[]; bulkItems: BulkItem[]; onSaved: () => void }) => {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState(size.mode)
  const [bulk, setBulk] = useState(size.profile.bulk_inventory_item_id ?? "none")
  const [grams, setGrams] = useState(size.profile.bulk_half_grams_per_unit ? String(size.profile.bulk_half_grams_per_unit / 2) : "")
  const [labour, setLabour] = useState(dollarsOf(size.profile.labour_micro))
  const [lines, setLines] = useState(size.profile.materials)
  const [busy, setBusy] = useState(false)
  const weighted = size.items.some((i) => i.stock_unit === "half_gram")
  const id = `size-${size.variant_id}`

  const save = async () => {
    setBusy(true)
    try {
      await saveSizeProfile(size.variant_id, {
        mode,
        bulk_inventory_item_id: mode === "in_house" && !weighted && bulk !== "none" ? bulk : null,
        bulk_grams_per_unit: mode === "in_house" && !weighted && bulk !== "none" && grams.trim() ? Number(grams) : null,
        labour: mode === "in_house" && labour.trim() ? labour : null,
        materials: mode === "in_house" ? lines.filter((l) => l.material_id && l.quantity > 0) : [],
      })
      toast.success("Cost saved")
      setOpen(false)
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2 px-6 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Text size="small" weight="plus">{size.variant_title ?? size.sku ?? "Size"}</Text>
        <Badge size="2xsmall" color={size.mode === "in_house" ? "purple" : "grey"}>{size.mode === "in_house" ? "packaged in house" : "prepackaged"}</Badge>
        {size.cost_incomplete && <Badge size="2xsmall" color="orange">cost incomplete</Badge>}
        <Text size="small" className="tabular-nums">
          cost {size.unit_cost_micro === null ? "unknown" : unitDollars(size.unit_cost_micro)} · price {size.price_cents === null ? "none" : money(size.price_cents)}
          {size.margin_percent !== null ? ` · margin ${size.margin_percent}% (${money(size.profit_cents ?? 0)})` : ""}
        </Text>
        <Button size="small" variant="transparent" onClick={() => setOpen(!open)}>{open ? "Close" : "Edit"}</Button>
      </div>
      {size.parts_cents && size.mode === "in_house" && (
        <Text size="xsmall" className="text-ui-fg-subtle">
          bulk {money(size.parts_cents.bulk)} + materials {money(size.parts_cents.materials)} + labour {money(size.parts_cents.labour)} per unit
        </Text>
      )}
      {size.items.map((item) => (
        <Text key={item.inventory_item_id} size="xsmall" className="text-ui-fg-subtle">
          Average cost of the stock ({item.sku ?? "item"}): {item.unit_cost_micro === null ? "unknown (no cost entered at receiving yet)" : item.stock_unit === "half_gram" ? `${unitDollars(item.unit_cost_micro * 2)} per g (${unitDollars(item.unit_cost_micro * 896)} per lb)` : `${unitDollars(item.unit_cost_micro)} per unit`}
        </Text>
      ))}
      {size.incomplete.map((reason) => <Text key={reason} size="xsmall" className="text-ui-fg-warning">{reason}</Text>)}
      {open && (
        <div className="flex flex-col gap-3 rounded-lg border border-ui-border-base p-3">
          <div>
            <Label size="small" htmlFor={`${id}-mode`}>How is this size made?</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as "prepackaged" | "in_house")} disabled={busy}>
              <Select.Trigger id={`${id}-mode`} aria-label="How this size is made"><Select.Value /></Select.Trigger>
              <Select.Content>
                <Select.Item value="prepackaged">Prepackaged: bought ready to sell (cost = what you paid)</Select.Item>
                <Select.Item value="in_house">Packaged in house from bulk</Select.Item>
              </Select.Content>
            </Select>
          </div>
          {mode === "in_house" && (
            <>
              {weighted
                ? <Text size="xsmall" className="text-ui-fg-subtle">Sold from a weight pool: the bulk share is the grams this size draws at the pool's average cost per gram. Add the packaging below.</Text>
                : (
                  <div className="flex flex-wrap items-end gap-2">
                    <div>
                      <Label size="small">Made from bulk</Label>
                      <Select value={bulk} onValueChange={setBulk} disabled={busy}>
                        <Select.Trigger aria-label="Bulk item" className="w-56"><Select.Value placeholder="Not linked" /></Select.Trigger>
                        <Select.Content>
                          <Select.Item value="none">Not linked (materials and labour only)</Select.Item>
                          {bulkItems.map((b) => <Select.Item key={b.inventory_item_id} value={b.inventory_item_id}>{b.sku ?? b.title} ({b.unit_cost_micro === null ? "no cost yet" : `${unitDollars(b.unit_cost_micro * 2)}/g`})</Select.Item>)}
                        </Select.Content>
                      </Select>
                    </div>
                    {bulk !== "none" && <div><Label size="small" htmlFor={`${id}-g`}>Grams per unit</Label><Input id={`${id}-g`} className="w-24" inputMode="decimal" value={grams} onChange={(e) => setGrams(e.target.value)} /></div>}
                  </div>
                )}
              <div className="flex flex-col gap-2">
                <Label size="small">Packaging materials per unit</Label>
                {lines.map((line, i) => (
                  <div key={i} className="flex items-end gap-2">
                    <Select value={line.material_id || "pick"} onValueChange={(v) => setLines(lines.map((l, j) => (j === i ? { ...l, material_id: v } : l)))} disabled={busy}>
                      <Select.Trigger aria-label="Material" className="w-56"><Select.Value placeholder="Choose" /></Select.Trigger>
                      <Select.Content>{materials.filter((m) => m.active).map((m) => <Select.Item key={m.id} value={m.id}>{m.name} ({unitDollars(m.unit_micro)})</Select.Item>)}</Select.Content>
                    </Select>
                    <Input aria-label="Quantity" className="w-20" inputMode="decimal" value={String(line.quantity)} onChange={(e) => setLines(lines.map((l, j) => (j === i ? { ...l, quantity: Number(e.target.value) || 0 } : l)))} />
                    <Button size="small" variant="transparent" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</Button>
                  </div>
                ))}
                <div><Button size="small" variant="secondary" disabled={busy || materials.length === 0} onClick={() => setLines([...lines, { material_id: "", quantity: 1 }])}>Add material</Button></div>
                {materials.length === 0 && <Text size="xsmall" className="text-ui-fg-subtle">Add packaging materials first (Product costs page).</Text>}
              </div>
              <div><Label size="small" htmlFor={`${id}-labour`}>Labour per unit, dollars (optional)</Label><Input id={`${id}-labour`} className="w-28" inputMode="decimal" value={labour} onChange={(e) => setLabour(e.target.value)} /></div>
              {lines.some((l) => !l.material_id) && <Alert variant="warning">Choose a material for every line, or remove the line.</Alert>}
            </>
          )}
          <div className="flex gap-2">
            <Button size="small" isLoading={busy} disabled={lines.some((l) => !l.material_id)} onClick={save}>Save</Button>
            <Button size="small" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          </div>
          <Text size="xsmall" className="text-ui-fg-subtle">Changing this changes future unit costs only. Orders already paid keep the cost recorded when they were paid.</Text>
        </div>
      )}
    </div>
  )
}
