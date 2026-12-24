import { Alert, Button, Input, Label, Select, Text, toast } from "@medusajs/ui"
import { useState } from "react"
import { applyRestock, previewRestock, rollbackRestock, type RestockPreview, type StockRow } from "../../lib/inventory-api"
import { formatStock, receivingDisplay } from "../../../lib/inventory/weight"
import { REMOVAL_REASONS } from "../../../lib/inventory/restock/removal"
import { formatCents, microToCents } from "../../../lib/costing/micro"

/** Same stored preview, live validation, actor, ledger and undo as Restock by file. */
export const StockAction = ({ item, onSaved }: { item: StockRow; onSaved: () => void }) => {
  const [action, setAction] = useState<"receive" | "remove" | null>(() => {
    if (typeof window === "undefined") return null
    const params = new URLSearchParams(window.location.search)
    return params.get("stock_action") === "remove" && params.get("stock_item") === item.inventory_item_id ? "remove" : null
  })
  const [mode, setMode] = useState<"add" | "set">("add")
  const [amount, setAmount] = useState("")
  const [unit, setUnit] = useState("g")
  const [reason, setReason] = useState("")
  const [note, setNote] = useState("")
  const [cost, setCost] = useState("")
  const [costUnit, setCostUnit] = useState("lb")
  const [supplier, setSupplier] = useState("")
  const [preview, setPreview] = useState<RestockPreview | null>(null)
  const [applyWarnings, setApplyWarnings] = useState<Awaited<ReturnType<typeof applyRestock>>["warnings"]>([])
  const [undoId, setUndoId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const weighted = item.stock_unit === "half_gram"
  const id = `stock-${item.inventory_item_id}`
  const display = (n: number | null) => n === null ? "Unknown" : weighted ? receivingDisplay(n) : formatStock(n)
  const buildPreview = async () => {
    if (!amount.trim() || !item.sku) return
    setBusy(true)
    try {
      const withCost = action === "receive" && mode === "add"
      const csv = [["sku", "quantity", "unit", "mode", "reason", "note", "cost", "cost_unit", "supplier"], [item.sku, amount, weighted ? unit : "", action === "remove" ? "remove" : mode, reason, note, withCost ? cost : "", withCost && cost.trim() && weighted ? costUnit : "", withCost ? supplier : ""]]
        .map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(",")).join("\n")
      setPreview(await previewRestock(new File([csv], "stock-adjustment.csv", { type: "text/csv" }), action === "remove" ? "remove" : mode))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const apply = async () => {
    if (!preview) return
    setBusy(true)
    try {
      const result = await applyRestock(preview.import_id, preview.rows.filter((r) => r.status === "ok").map((r) => r.row))
      if (!result.applied) throw new Error(result.skipped[0]?.reason ?? "Stock changed. Preview again.")
      setApplyWarnings(result.warnings)
      setUndoId(preview.import_id)
      setPreview(null)
      setAction(null)
      setAmount("")
      setCost("")
      setSupplier("")
      toast.success(action === "remove" ? "Stock removed" : "Stock received")
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const undo = async () => {
    if (!undoId) return
    setBusy(true)
    try {
      const result = await rollbackRestock(undoId)
      if (result.conflicts.length) throw new Error(result.conflicts.map((c) => c.reason).join(" "))
      toast.success("Stock change undone")
      setUndoId(null)
      setApplyWarnings([])
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-2 flex w-full flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button size="small" variant="secondary" disabled={!item.sku || busy} onClick={() => { setAction("receive"); setPreview(null) }}>Receive stock</Button>
        <Button size="small" variant="secondary" disabled={!item.sku || busy} onClick={() => { setAction("remove"); setPreview(null) }}>Remove stock</Button>
        {undoId && <Button size="small" variant="transparent" isLoading={busy} onClick={undo}>Undo last stock change</Button>}
      </div>
      {applyWarnings.map((warning) => <Alert key={`${warning.row}-${warning.sku}`} variant="warning">
        Row {warning.row} ({warning.sku ?? "item"}): {warning.message}
      </Alert>)}
      {undoId && <Text size="xsmall" className="text-ui-fg-subtle">Stock updated. Rebuild Buying to refresh its saved forecast.</Text>}
      {action && <div className="flex flex-col gap-3 rounded-lg border border-ui-border-base p-3">
        <Text size="small" weight="plus">{action === "remove" ? "Remove stock" : "Receive stock"}</Text>
        <Text size="xsmall" className="text-ui-fg-subtle">Available now: {weighted ? formatStock(item.available * 2, "half_gram") : item.available}. Reserved stock cannot be removed.</Text>
        <div className="flex flex-wrap items-end gap-2">
          <div><Label size="small" htmlFor={`${id}-amount`}>Amount</Label><Input id={`${id}-amount`} className="w-32" value={amount} placeholder={weighted ? "1" : "10"} disabled={busy || !!preview} onChange={(e) => setAmount(e.target.value)} /></div>
          {weighted && <div><Label size="small">Unit</Label><Select value={unit} onValueChange={setUnit} disabled={busy || !!preview}><Select.Trigger aria-label="Stock amount unit" className="w-24"><Select.Value /></Select.Trigger><Select.Content>{["g", "oz", "lb"].map((u) => <Select.Item key={u} value={u}>{u}</Select.Item>)}</Select.Content></Select></div>}
          {action === "receive" && <div><Label size="small">Mode</Label><Select value={mode} onValueChange={(v) => setMode(v as "add" | "set")} disabled={busy || !!preview}><Select.Trigger aria-label="Receiving mode" className="w-40"><Select.Value /></Select.Trigger><Select.Content><Select.Item value="add">Add received stock</Select.Item><Select.Item value="set">Set weigh-in count</Select.Item></Select.Content></Select></div>}
        </div>
        {action === "remove" && <div><Label size="small">Removal reason (required)</Label><Select value={reason} onValueChange={setReason} disabled={busy || !!preview}><Select.Trigger aria-label="Removal reason"><Select.Value placeholder="Choose a reason" /></Select.Trigger><Select.Content>{Object.entries(REMOVAL_REASONS).filter(([key]) => key !== "converted_to_product").map(([key, label]) => <Select.Item key={key} value={key}>{label}</Select.Item>)}</Select.Content></Select></div>}
        {action === "receive" && mode === "add" && <div className="flex flex-wrap items-end gap-2">
          <div><Label size="small" htmlFor={`${id}-cost`}>Cost paid (optional)</Label><Input id={`${id}-cost`} className="w-32" inputMode="decimal" value={cost} placeholder={weighted ? "1800" : "4.25"} disabled={busy || !!preview} onChange={(e) => setCost(e.target.value)} /></div>
          <div><Label size="small">{weighted ? "Per" : "Per unit"}</Label>{weighted ? <Select value={costUnit} onValueChange={setCostUnit} disabled={busy || !!preview}><Select.Trigger aria-label="Cost per" className="w-24"><Select.Value /></Select.Trigger><Select.Content>{["lb", "oz", "g"].map((u) => <Select.Item key={u} value={u}>{u}</Select.Item>)}</Select.Content></Select> : <Text size="small" className="py-2">each</Text>}</div>
          <div><Label size="small" htmlFor={`${id}-supplier`}>Supplier / farm (optional)</Label><Input id={`${id}-supplier`} className="w-48" maxLength={120} value={supplier} disabled={busy || !!preview} onChange={(e) => setSupplier(e.target.value)} /></div>
          <Text size="xsmall" className="basis-full text-ui-fg-subtle">Staff only. Leave the cost empty if you do not know it: the stock is then shown as "cost unknown".</Text>
        </div>}
        <div><Label size="small" htmlFor={`${id}-note`}>Note {action === "remove" && reason === "other" ? "(required)" : "(optional)"}</Label><Input id={`${id}-note`} maxLength={500} value={note} disabled={busy || !!preview} onChange={(e) => setNote(e.target.value)} /></div>
        {preview && preview.rows.map((r) => <div key={r.row}>
          <Text size="small">Before: {display(r.before)}. After: {display(r.after)}.</Text>
          {action === "receive" && (r.cost
            ? <Text size="small">Cost: ${formatCents(microToCents(r.cost.total_micro))} for this receipt ({r.cost.entered} per {r.cost.cost_unit}){r.cost.supplier ? `, from ${r.cost.supplier}` : ""}.</Text>
            : r.status === "ok" && (r.delta ?? 0) > 0 && <Text size="small" className="text-ui-fg-subtle">No cost entered: this stock will show as "cost unknown".</Text>)}
          {r.errors.map((error) => <Alert key={error} variant="error">{error}</Alert>)}
          {r.warnings.map((warning) => <Alert key={warning} variant="warning">{warning}</Alert>)}
        </div>)}
        <div className="flex flex-wrap gap-2">
          {!preview ? <Button size="small" isLoading={busy} disabled={!amount.trim() || (action === "remove" && (!reason || (reason === "other" && !note.trim())))} onClick={buildPreview}>Preview stock change</Button> : <>
            <Button size="small" variant={action === "remove" ? "danger" : "primary"} isLoading={busy} disabled={!preview.counts.ok} onClick={apply}>Confirm {action === "remove" ? "removal" : "stock change"}</Button>
            <Button size="small" variant="secondary" disabled={busy} onClick={() => setPreview(null)}>Edit</Button>
          </>}
          <Button size="small" variant="transparent" disabled={busy} onClick={() => { setAction(null); setPreview(null) }}>Cancel</Button>
        </div>
      </div>}
    </div>
  )
}
