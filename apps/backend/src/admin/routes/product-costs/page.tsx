import { defineRouteConfig } from "@medusajs/admin-sdk"
import { CurrencyDollar } from "@medusajs/icons"
import { Alert, Badge, Button, Checkbox, Container, Heading, Input, Label, Table, Text, toast } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { ApiError, addMaterial, getAllSizeCosts, getRuns, patchMaterial, removeMaterial, undoRun, unitDollars } from "../../lib/costs-api"
import { dateTime, money } from "../../lib/inventory-api"

const ProductCostsPage = () => {
  const queryClient = useQueryClient()
  const [onlyIncomplete, setOnlyIncomplete] = useState(false)
  const [search, setSearch] = useState("")
  const [name, setName] = useState("")
  const [cost, setCost] = useState("")
  const { data, error, isLoading } = useQuery({ queryKey: ["all-size-costs"], queryFn: getAllSizeCosts, retry: false })
  const runs = useQuery({ queryKey: ["make-runs"], queryFn: getRuns, retry: false })
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["all-size-costs"] })
    queryClient.invalidateQueries({ queryKey: ["make-runs"] })
  }
  if (error instanceof ApiError && error.status === 403) return <Container className="px-6 py-4"><Text size="small">Product costs are visible to the owner, managers and the accountant.</Text></Container>

  const sizes = (data?.sizes ?? []).filter((s) => (!onlyIncomplete || s.cost_incomplete) && (!search || `${s.product_title} ${s.variant_title ?? ""}`.toLowerCase().includes(search.toLowerCase())))
  const guard = async (job: () => Promise<unknown>, ok: string) => {
    try {
      await job()
      toast.success(ok)
      refresh()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <div className="flex items-center gap-2"><Heading level="h1">Product costs</Heading><Badge size="2xsmall" color="grey">staff only</Badge></div>
        <Text size="small" className="text-ui-fg-subtle">
          What each size costs you, what it sells for and the margin. Prepackaged sizes use the average of what you paid when receiving stock. Sizes packaged in house add the bulk
          share, packaging materials and labour. A size with a missing cost shows "cost incomplete": no number is made up. Edit a size on its product page.
        </Text>
        {data?.counts && <Text size="small" className="mt-1">{data.counts.sizes} sizes, {data.counts.in_house} packaged in house, {data.counts.incomplete} with cost incomplete.</Text>}
        <div className="mt-3 flex flex-wrap items-end gap-4">
          <div><Label size="small" htmlFor="pc-search">Find a product</Label><Input id="pc-search" size="small" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          <div className="flex items-center gap-2 pb-1"><Checkbox id="pc-inc" checked={onlyIncomplete} onCheckedChange={(v) => setOnlyIncomplete(v === true)} /><Label htmlFor="pc-inc" size="small">Only cost incomplete</Label></div>
        </div>
      </Container>

      {error && <Alert variant="error">{(error as Error).message}</Alert>}
      {isLoading && <Text size="small" className="px-1 text-ui-fg-subtle">Loading...</Text>}

      <Container className="p-0">
        <div role="region" aria-label="Table, scrollable" tabIndex={0} className="max-h-[600px] overflow-auto">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Product</Table.HeaderCell>
                <Table.HeaderCell>Size</Table.HeaderCell>
                <Table.HeaderCell>Made</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Unit cost</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Price</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Margin</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {sizes.slice(0, 300).map((s) => (
                <Table.Row key={s.variant_id}>
                  <Table.Cell className="whitespace-normal"><Link className="text-ui-fg-interactive hover:underline" to={`/products/${s.product_id}`}>{s.product_title}</Link></Table.Cell>
                  <Table.Cell>{s.variant_title ?? s.sku}</Table.Cell>
                  <Table.Cell>{s.mode === "in_house" ? "In house" : "Prepackaged"}</Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{unitDollars(s.unit_cost_micro)}</Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{s.price_cents === null ? "-" : money(s.price_cents)}</Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{s.margin_percent === null ? "-" : `${s.margin_percent}%`}</Table.Cell>
                  <Table.Cell className="whitespace-normal">{s.cost_incomplete ? <Badge size="2xsmall" color="orange" title={s.incomplete.join(" ")}>cost incomplete</Badge> : <Badge size="2xsmall" color="green">complete</Badge>}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
        {sizes.length > 300 && <div className="px-6 py-3"><Text size="small" className="text-ui-fg-subtle">Showing 300 of {sizes.length} sizes. Search for a product or tick "Only cost incomplete" to narrow the list.</Text></div>}
      </Container>

      <Container className="px-6 py-4">
        <Heading level="h2">Packaging materials</Heading>
        <Text size="small" className="text-ui-fg-subtle">Jar, lid, label, bag, cone, tube, box, exit bag... Each has a price per piece. Changing a price changes future unit costs only.</Text>
        <div className="mt-2 flex flex-col gap-2">
          {(data?.materials ?? []).map((m) => (
            <div key={m.id} className="flex flex-wrap items-center gap-2">
              <Text size="small" className="w-48">{m.name}{m.active ? "" : " (not in use)"}</Text>
              <Text size="small" className="w-28 tabular-nums">{unitDollars(m.unit_micro)}</Text>
              <Button size="small" variant="secondary" onClick={() => { const v = window.prompt(`New price per piece for ${m.name} (dollars)`, m.unit_micro === null ? "" : String(m.unit_micro / 100_000_000)); if (v !== null) guard(() => patchMaterial(m.id, { cost: v.trim() || null }), "Price saved") }}>Change price</Button>
              <Button size="small" variant="transparent" onClick={() => guard(() => patchMaterial(m.id, { active: !m.active }), m.active ? "Material retired" : "Material back in use")}>{m.active ? "Retire" : "Use again"}</Button>
              <Button size="small" variant="transparent" onClick={() => { if (window.confirm(`Remove ${m.name}? Sizes using it become cost incomplete.`)) guard(() => removeMaterial(m.id), "Material removed") }}>Remove</Button>
            </div>
          ))}
          <div className="flex flex-wrap items-end gap-2 pt-2">
            <div><Label size="small" htmlFor="mat-name">New material</Label><Input id="mat-name" size="small" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><Label size="small" htmlFor="mat-cost">Price per piece, dollars</Label><Input id="mat-cost" size="small" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></div>
            <Button size="small" disabled={!name.trim()} onClick={() => guard(async () => { await addMaterial({ name: name.trim(), cost: cost.trim() || null }); setName(""); setCost("") }, "Material added")}>Add</Button>
          </div>
        </div>
      </Container>

      <Container className="px-6 py-4">
        <Heading level="h2">Units made from bulk</Heading>
        <Text size="small" className="text-ui-fg-subtle">Made on a product page ("Make units from bulk"). Undo puts the grams back and removes the units while that is still safe.</Text>
        {(runs.data?.runs ?? []).length === 0 && <Text size="small" className="mt-1">No units made yet.</Text>}
        {(runs.data?.runs ?? []).map((r) => (
          <div key={r.id} className="mt-1 flex flex-wrap items-center gap-2">
            <Text size="small">{dateTime(r.created_at)}: {r.quantity} x {r.pool_sku ?? "units"} from {r.bulk_sku ?? "bulk"} ({r.bulk_half_grams / 2} g), cost {money(r.total_cents)}</Text>
            <Badge size="2xsmall" color={r.status === "made" ? "green" : "grey"}>{r.status === "made" ? "made" : "undone"}</Badge>
            {r.status === "made" && <Button size="small" variant="secondary" onClick={() => guard(async () => { const x = await undoRun(r.id); if (!x.undone) throw new Error(x.conflicts.join(" ") || "Could not undo.") }, "Undone")}>Undo</Button>}
          </div>
        ))}
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({ label: "Product costs", icon: CurrencyDollar })

export default ProductCostsPage
