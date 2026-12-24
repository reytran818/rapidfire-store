import { formatStock, receivingDisplay } from "../../../lib/inventory/weight"
import { formatCents, microToCents } from "../../../lib/costing/micro"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ArrowUpTray } from "@medusajs/icons"
import { Alert, Badge, Button, Checkbox, Container, Heading, Label, Select, Table, Text, toast } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo, useRef, useState } from "react"
import {
  applyRestock,
  dateTime,
  download,
  listImports,
  previewRestock,
  rollbackRestock,
  type RestockPreview,
  type RestockRow,
  type StockImport,
} from "../../lib/inventory-api"

const STATUS_COLOR = { ok: "green", unchanged: "grey", error: "red" } as const
const IMPORT_COLOR = { previewed: "grey", applied: "green", rolled_back: "orange", failed: "red" } as const
const IMPORT_LABEL = { previewed: "Previewed only", applied: "Applied", rolled_back: "Undone", failed: "Failed" } as const
type Filter = "all" | "ok" | "error" | "unchanged"

const RowDetail = ({ r }: { r: RestockRow }) => (
  <>
    {r.errors.map((e) => (
      <Text key={e} size="xsmall" className="text-ui-fg-error">{e}</Text>
    ))}
    {r.warnings.map((w) => (
      <Text key={w} size="xsmall" className="text-ui-fg-subtle">{w}</Text>
    ))}
  </>
)

const RestockPage = () => {
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<"add" | "set" | "remove">("add")
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<RestockPreview | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [filter, setFilter] = useState<Filter>("all")
  const [result, setResult] = useState<string | null>(null)
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null)

  const history = useQuery({ queryKey: ["stock-imports"], queryFn: () => listImports(0) })

  const rows = useMemo(
    () => (preview?.rows ?? []).filter((r) => filter === "all" || r.status === filter),
    [preview, filter]
  )

  const onFile = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    setResult(null)
    try {
      const p = await previewRestock(file, mode)
      setPreview(p)
      setSelected(new Set(p.rows.filter((r) => r.status === "ok").map((r) => r.row)))
      setFilter("all")
    } catch (e) {
      setPreview(null)
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ""
    }
  }

  const apply = async () => {
    if (!preview) return
    setBusy(true)
    try {
      const r = await applyRestock(preview.import_id, [...selected])
      setResult(`Stock updated for ${r.applied} item(s). ${r.ledger_rows} entries written to Stock history.${r.warnings?.length ? ` Check: ${r.warnings.map((w) => `row ${w.row} (${w.sku ?? "item"}): ${w.message}`).join(" ")}` : ""}`)
      toast.success("Restock applied")
      setPreview(null)
      queryClient.invalidateQueries({ queryKey: ["stock-imports"] })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const undo = async (id: string) => {
    setBusy(true)
    try {
      const r = await rollbackRestock(id)
      setConfirmUndo(null)
      setResult(
        `Undone for ${r.restored} item(s).` +
          (r.conflicts.length ? ` ${r.conflicts.length} item(s) were left alone because their stock changed afterwards: ${r.conflicts.map((c) => c.sku ?? c.label).join(", ")}.` : "")
      )
      queryClient.invalidateQueries({ queryKey: ["stock-imports"] })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const toggle = (row: number, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur)
      if (on) next.add(row)
      else next.delete(row)
      return next
    })

  const applicable = preview ? preview.rows.filter((r) => r.status === "ok" && selected.has(r.row)).length : 0

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <div>
          <Heading level="h1">Restock by file</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Upload a CSV or Excel file to set exact counts, add received stock or remove available stock at the Rapidfire Warehouse. You see every
            before and after first; nothing changes until you press Apply, and an applied file can be undone.
          </Text>
        </div>
        <Button size="small" variant="secondary" onClick={() => download("/admin/inventory-ops/restock/stock.csv", "stock-template.csv").catch((e) => toast.error(e.message))}>
          Download current stock as a template
        </Button>
      </Container>

      <Alert variant="info">
        Columns: <strong>sku</strong> (or <strong>handle</strong> and optional <strong>size</strong>) and <strong>quantity</strong>; optional <strong>mode</strong>{" "}
        (set, add or remove), <strong>unit</strong>, <strong>reason</strong> and <strong>note</strong> per row.
        When receiving, add <strong>cost</strong> (dollars), <strong>cost_unit</strong> (lb, oz or g for flower; each unit for packs) and
        <strong> supplier</strong> (the farm) to record what it cost: this is staff only and feeds profit reports. A row with no cost shows as "cost unknown".
        Flower quantities use g, oz or lb, for example 2 lb, 448 g, 16 oz or +3.5g. A unit column also works.
        Flower previews show grams, pounds and ounces. Pack pools use whole units.
        Remove needs a reason: returned_to_supplier, moved_to_wholesale, damaged_or_expired, destroyed, count_correction or other (with a note).
        Only available stock can be removed. A plus means add; exact set counts use the pool SKU or bare handle.
      </Alert>

      {result && <Alert variant="success">{result}</Alert>}

      <Container className="flex flex-wrap items-end gap-4 px-6 py-4">
        <div className="w-56">
          <Label size="small">Rows without their own mode</Label>
          <Select size="small" value={mode} onValueChange={(v) => setMode(v as "add" | "set" | "remove")}>
            <Select.Trigger aria-label="Default mode">
              <Select.Value />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="add">Add to current stock</Select.Item>
              <Select.Item value="set">Set exact count</Select.Item>
              <Select.Item value="remove">Remove available stock</Select.Item>
            </Select.Content>
          </Select>
        </div>
        <div>
          <Label htmlFor="restock-file" size="small">CSV or Excel file (up to 5 MB, 5,000 rows)</Label>
          <input
            id="restock-file"
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,text/csv"
            disabled={busy}
            className="block text-sm"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </div>
        {busy && <Text size="small" className="text-ui-fg-subtle">Working...</Text>}
      </Container>

      {preview && (
        <Container className="divide-y p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
            <div>
              <Heading level="h2">Preview of {preview.file_name}</Heading>
              <Text size="small" className="text-ui-fg-subtle">
                {preview.counts.ok} ready, {preview.counts.unchanged} unchanged, {preview.counts.errors} with problems. Applying changes{" "}
                {preview.counts.items} item(s). Check each before and after below.
              </Text>
              {preview.already_applied && (
                <Text size="small" className="text-ui-fg-error">
                  This exact file was already applied on {dateTime(preview.already_applied.applied_at)}. Applying it again adds the stock twice.
                </Text>
              )}
            </div>
            <div className="flex gap-2">
              <Button size="small" variant="secondary" onClick={() => setPreview(null)} disabled={busy}>Discard</Button>
              <Button size="small" onClick={apply} isLoading={busy} disabled={applicable === 0}>Apply {applicable} row(s)</Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1 px-6 py-3" role="tablist" aria-label="Rows">
            {(["all", "ok", "error", "unchanged"] as Filter[]).map((f) => (
              <Button key={f} role="tab" aria-selected={filter === f} size="small" variant={filter === f ? "primary" : "transparent"} onClick={() => setFilter(f)}>
                {f === "all" ? "All" : f === "ok" ? "Ready" : f === "error" ? "Problems" : "No change"}
              </Button>
            ))}
          </div>
          <div role="region" aria-label="Table, scrollable" tabIndex={0} className="overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>Apply</Table.HeaderCell>
                  <Table.HeaderCell>Row</Table.HeaderCell>
                  <Table.HeaderCell>Item</Table.HeaderCell>
                  <Table.HeaderCell>File says</Table.HeaderCell>
                  <Table.HeaderCell>Cost</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">Before</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">After</Table.HeaderCell>
                  <Table.HeaderCell>Status</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((r) => (
                  <Table.Row key={r.row} className="align-top">
                    <Table.Cell>
                      <Checkbox
                        aria-label={`Apply row ${r.row}`}
                        checked={selected.has(r.row)}
                        disabled={r.status !== "ok"}
                        onCheckedChange={(v) => toggle(r.row, v === true)}
                      />
                    </Table.Cell>
                    <Table.Cell className="tabular-nums">{r.row}</Table.Cell>
                    <Table.Cell className="min-w-[240px] whitespace-normal">
                      <Text size="small">{r.label ?? r.input.sku ?? r.input.handle}</Text>
                      <Text size="xsmall" className="text-ui-fg-subtle">{r.sku ?? ""}</Text>
                      <RowDetail r={r} />
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap">
                      {r.input.mode === "set" ? "set to" : r.input.mode} {r.input.quantity ?? "?"} {r.input.unit ?? (r.stock_unit === "half_gram" ? "(unit missing)" : "units")}
                      {r.input.size ? ` (${r.input.size})` : ""}
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap">
                      {r.cost ? `$${formatCents(microToCents(r.cost.total_micro))}${r.cost.supplier ? ` (${r.cost.supplier})` : ""}` : (r.delta ?? 0) > 0 ? "unknown" : "-"}
                    </Table.Cell>
                    <Table.Cell className="text-right tabular-nums">{r.before === null ? "-" : r.stock_unit === "half_gram" ? receivingDisplay(r.before) : formatStock(r.before)}</Table.Cell>
                    <Table.Cell className="text-right tabular-nums">{r.after === null ? "-" : r.stock_unit === "half_gram" ? receivingDisplay(r.after) : formatStock(r.after)}</Table.Cell>
                    <Table.Cell>
                      <Badge size="2xsmall" color={STATUS_COLOR[r.status]}>
                        {r.status === "ok" ? "Ready" : r.status === "error" ? "Problem" : "No change"}
                      </Badge>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        </Container>
      )}

      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Past files</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Undo puts back what a file changed, item by item. An item whose stock was changed by a person or another file afterwards is left alone.
          </Text>
        </div>
        {history.error && <Alert variant="error">{(history.error as Error).message}</Alert>}
        <div role="region" aria-label="Table, scrollable" tabIndex={0} className="overflow-x-auto">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>File</Table.HeaderCell>
                <Table.HeaderCell>Uploaded</Table.HeaderCell>
                <Table.HeaderCell>Result</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {(history.data?.imports ?? []).map((i: StockImport) => (
                <Table.Row key={i.id}>
                  <Table.Cell>{i.file_name}</Table.Cell>
                  <Table.Cell className="whitespace-nowrap">{dateTime(i.created_at)}</Table.Cell>
                  <Table.Cell className="whitespace-normal">
                    {i.summary ? `${i.summary.rows ?? 0} rows, ${i.summary.items ?? 0} items (mode ${i.mode})` : ""}
                    {i.rollback ? ` · undone ${i.rollback.restored}, left alone ${i.rollback.conflicts}` : ""}
                  </Table.Cell>
                  <Table.Cell><Badge size="2xsmall" color={IMPORT_COLOR[i.status]}>{IMPORT_LABEL[i.status]}</Badge></Table.Cell>
                  <Table.Cell className="whitespace-nowrap">
                    <a className="mr-3 text-ui-fg-base underline" href="/app/inventory-ledger">History</a>
                    {i.status === "applied" &&
                      (confirmUndo === i.id ? (
                        <>
                          <Button size="small" variant="danger" isLoading={busy} onClick={() => undo(i.id)}>Yes, undo it</Button>{" "}
                          <Button size="small" variant="transparent" onClick={() => setConfirmUndo(null)}>Cancel</Button>
                        </>
                      ) : (
                        <Button size="small" variant="secondary" onClick={() => setConfirmUndo(i.id)}>Undo</Button>
                      ))}
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
        {history.data && history.data.imports.length === 0 && (
          <div className="px-6 py-6"><Text size="small" className="text-ui-fg-subtle">No files yet.</Text></div>
        )}
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Restock by file",
  icon: ArrowUpTray,
  nested: "/products",
  rank: 4,
})

export default RestockPage
