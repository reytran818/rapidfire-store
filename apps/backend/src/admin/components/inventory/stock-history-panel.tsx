import { StockAction } from "./stock-action"
import { formatStock } from "../../../lib/inventory/weight"
import { Badge, Button, Container, Heading, Input, Text, toast } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { listMovements, productStock, setThreshold, type StockRow } from "../../lib/inventory-api"
import { MovementTable } from "./movement-table"
import { useStaffMe } from "../../lib/staff-api"

const ThresholdEditor = ({ productId, current, source, grams, onSaved }: { productId: string; current: number; grams: boolean; source: StockRow["threshold_source"]; onSaved: () => void }) => {
  const [value, setValue] = useState(String(current))
  const [busy, setBusy] = useState(false)
  const save = async (clear: boolean) => {
    const n = clear ? null : Number(value)
    if (!clear && (!Number.isFinite(n) || (n as number) < 0 || !Number.isInteger((n as number) * (grams ? 2 : 1)))) return toast.error(grams ? "Enter 0 or more in 0.5 g steps." : "Enter a whole number, 0 or more.")
    setBusy(true)
    try {
      await setThreshold({ product_id: productId }, n)
      toast.success(clear ? "Back to the store default" : "Alert level saved")
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input size="small" type="number" min={0} className="w-20" step={grams ? 0.5 : 1} aria-label={grams ? "Alert level in grams for this product" : "Alert level in units for this product"} value={value} onChange={(e) => setValue(e.target.value)} />
      <Button size="small" variant="secondary" isLoading={busy} disabled={value === String(current)} onClick={() => save(false)}>Save alert level</Button>
      {source === "product" && <Button size="small" variant="transparent" isLoading={busy} onClick={() => save(true)}>Use store default</Button>}
    </div>
  )
}

/** Stock now, alert level and recent history for a product or one inventory item. */
export const StockHistoryPanel = ({ productId, inventoryItemId }: { productId?: string; inventoryItemId?: string }) => {
  const queryClient = useQueryClient()
  const stock = useQuery({
    queryKey: ["product-stock", productId],
    queryFn: () => productStock(productId as string),
    enabled: !!productId,
  })
  const me = useStaffMe()
  // Only a loaded profile that holds inventory.history asks for the history route; the server still decides.
  const canSeeHistory = !!me.data?.permissions.includes("inventory.history")
  const history = useQuery({
    enabled: canSeeHistory,
    queryKey: ["stock-movements-widget", productId, inventoryItemId],
    queryFn: () => listMovements({ product_id: productId, inventory_item_id: inventoryItemId, limit: 10 }),
  })
  const allItems = stock.data?.items ?? []
  // Items with no stock level, no stock tracking or an unpublished product have no count to show or edit.
  const items = allItems.filter((r): r is StockRow => r.state === "out" || r.state === "low" || r.state === "ok")
  const uncounted = allItems.filter((r) => !(r.state === "out" || r.state === "low" || r.state === "ok"))

  return (
    <Container id="stock-history" className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Stock and history</Heading>
        {canSeeHistory && <Link to="/inventory-ledger" className="text-ui-fg-base txt-compact-small underline">All stock history</Link>}
      </div>
      {productId && stock.error && <Text size="small" className="px-6 py-4 text-ui-fg-error">{(stock.error as Error).message}</Text>}
      {productId && stock.data && uncounted.length > 0 && (
        <div className="flex flex-col gap-y-1 px-6 py-4">
          {uncounted.map((r) => (
            <Text key={r.inventory_item_id} size="small" className="text-ui-fg-subtle">
              {r.label}: {r.state === "no_stock_level" ? "no stock level set at the warehouse" : r.state === "not_managed" ? "stock is not tracked" : "product is not published"}
            </Text>
          ))}
        </div>
      )}
      {productId && stock.data && items.length > 0 && (
        <div className="flex flex-col gap-y-3 px-6 py-4">
          {items.map((r) => (
            <div key={r.inventory_item_id} className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <Text size="small" weight="plus">{r.label}</Text>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {r.unit === "g" ? formatStock(r.stocked * 2, "half_gram") : r.stocked} in stock, {r.unit === "g" ? formatStock(r.reserved * 2, "half_gram") : r.reserved} reserved, {r.unit === "g" ? formatStock(r.available * 2, "half_gram") : r.available} available{r.unit !== "g" && r.is_pool ? " (shared stock, counted in the smallest size)" : ""}
                </Text>
              </div>
              <Badge size="2xsmall" color={r.state === "out" ? "red" : r.state === "low" ? "orange" : "green"}>
                {r.state === "out" ? "Out of stock" : r.state === "low" ? "Running low" : "OK"} (alert at {r.threshold}{r.unit === "g" ? " g" : ""})
              </Badge>
              <StockAction item={r} onSaved={() => { queryClient.invalidateQueries({ queryKey: ["product-stock", productId] }); queryClient.invalidateQueries({ queryKey: ["stock-movements-widget"] }) }} />
            </div>
          ))}
          <ThresholdEditor
            productId={productId}
            current={items[0].threshold}
            grams={items[0].unit === "g"}
            source={items[0].threshold_source}
            onSaved={() => queryClient.invalidateQueries({ queryKey: ["product-stock", productId] })}
          />
          <Text size="xsmall" className="text-ui-fg-subtle">Store default: {stock.data.default_threshold}{items[0]?.unit === "g" ? " g" : ""}. The alert level applies to every size of this product.</Text>
        </div>
      )}
      {canSeeHistory && history.isLoading && <Text size="small" className="px-6 py-4 text-ui-fg-subtle">Loading...</Text>}
      {history.error && <Text size="small" className="px-6 py-4 text-ui-fg-error">{(history.error as Error).message}</Text>}
      {history.data && history.data.movements.length === 0 && (
        <Text size="small" className="px-6 py-4 text-ui-fg-subtle">No stock changes recorded yet.</Text>
      )}
      {history.data && history.data.movements.length > 0 && <MovementTable rows={history.data.movements} showItem={!!productId && items.length > 1} />}
    </Container>
  )
}
