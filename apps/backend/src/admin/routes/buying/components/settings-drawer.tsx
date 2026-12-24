import { Button, Drawer, Hint, Input, Label, Table, Text, toast } from "@medusajs/ui"
import { useEffect, useState } from "react"
import { type BrandSettings, type ForecastSettings, getSettings, rebuildForecast, saveSettings } from "../forecast-api"

type Field = {
  key: Exclude<keyof ForecastSettings, "brands">
  label: string
  hint: string
  step?: string
}

const FIELDS: Field[] = [
  { key: "default_lead_time_days", label: "Default lead time (days)", hint: "From placing an order to stock on the shelf, for brands without their own." },
  { key: "target_coverage_days", label: "Target coverage (days)", hint: "How many days of stock an order should leave after it arrives." },
  { key: "review_period_days", label: "Buying cycle (days)", hint: "How often you place orders. Items are flagged if they would run low before the next cycle." },
  { key: "service_level", label: "Service level (0.5 to 0.999)", hint: "Chance of not running out during the lead time. Higher means more safety stock.", step: "0.01" },
  { key: "half_life_days", label: "Half-life (days)", hint: "How fast old sales stop counting. Shorter reacts faster but is noisier." },
  { key: "default_low_stock_threshold", label: "Default low-stock level", hint: "Used when a product has no low-stock level of its own (low-confidence items only)." },
]

type BrandRow = { slug: string; name: string; lead: string; pack: string; unit: NonNullable<BrandSettings["pack_size_unit"]>; supplier: string }

export const SettingsDrawer = ({
  open,
  onOpenChange,
  brands,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  brands: { slug: string; name: string }[]
  onSaved: () => void
}) => {
  const [form, setForm] = useState<Record<string, string>>({})
  const [rows, setRows] = useState<BrandRow[]>([])
  const [saving, setSaving] = useState(false)
  const [loaded, setLoaded] = useState<ForecastSettings | null>(null)

  useEffect(() => {
    if (!open) return
    getSettings()
      .then(({ settings }) => {
        setLoaded(settings)
        setForm(Object.fromEntries(FIELDS.map((f) => [f.key, String(settings[f.key])])))
        const known = new Map(brands.filter((b) => b.slug !== "none").map((b) => [b.slug, b.name]))
        for (const slug of Object.keys(settings.brands)) if (!known.has(slug)) known.set(slug, slug)
        setRows(
          [...known.entries()]
            .sort((a, b) => a[1].localeCompare(b[1]))
            .map(([slug, name]) => {
              const b = settings.brands[slug] ?? {}
              return { slug, name, lead: b.lead_time_days?.toString() ?? "", pack: b.pack_size?.toString() ?? "", unit: b.pack_size_unit ?? "legacy_pool_units", supplier: b.supplier ?? "" }
            })
        )
      })
      .catch((e) => toast.error((e as Error).message))
  }, [open, brands])

  const save = async () => {
    if (!loaded) return
    const patch: Record<string, unknown> = {}
    for (const f of FIELDS) {
      const n = Number(form[f.key])
      if (!Number.isFinite(n)) {
        toast.error(`${f.label}: enter a number`)
        return
      }
      if (n !== loaded[f.key]) patch[f.key] = n
    }
    const brandPatch: Record<string, BrandSettings | null> = {}
    for (const r of rows) {
      const next: BrandSettings = {}
      if (r.lead.trim()) next.lead_time_days = Number(r.lead)
      if (r.pack.trim()) {
        next.pack_size = Number(r.pack)
        next.pack_size_unit = r.unit
      }
      if (r.supplier.trim()) next.supplier = r.supplier.trim()
      const prev = loaded.brands[r.slug]
      if (JSON.stringify(prev ?? {}) === JSON.stringify(next)) continue
      brandPatch[r.slug] = Object.keys(next).length ? next : null
    }
    if (Object.keys(brandPatch).length) patch.brands = brandPatch
    if (!Object.keys(patch).length) {
      onOpenChange(false)
      return
    }
    setSaving(true)
    try {
      await saveSettings(patch)
      toast.info("Settings saved. Rebuilding the forecast...")
      await rebuildForecast()
      toast.success("Forecast rebuilt with the new settings")
      onSaved()
      onOpenChange(false)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const setRow = (slug: string, key: keyof BrandRow, value: string) =>
    setRows((all) => all.map((r) => (r.slug === slug ? { ...r, [key]: value } : r)))

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <Drawer.Content className="max-w-2xl">
        <Drawer.Header>
          <Drawer.Title>Forecast settings</Drawer.Title>
          <Drawer.Description>Changes apply when the forecast is rebuilt (saving rebuilds it now).</Drawer.Description>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-6 overflow-y-auto">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <div key={f.key} className="flex flex-col gap-y-1">
                <Label htmlFor={`fc-${f.key}`} size="small" weight="plus">
                  {f.label}
                </Label>
                <Input
                  id={`fc-${f.key}`}
                  type="number"
                  inputMode="decimal"
                  step={f.step ?? "1"}
                  value={form[f.key] ?? ""}
                  onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                />
                <Hint>{f.hint}</Hint>
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-y-2">
            <Text size="small" weight="plus">
              Per brand
            </Text>
            <Text size="small" className="text-ui-fg-subtle">
              Lead time and supplier pack size per brand. Leave empty to use the defaults. Pack size rounds suggested
              quantities up to whole packs. Grams apply to weight pools, inventory units to counted stock. Legacy pool units
              retain the pre-conversion pack quantity.
            </Text>
            <div className="max-h-[50vh] overflow-y-auto rounded-lg border border-ui-border-base">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>Brand</Table.HeaderCell>
                    <Table.HeaderCell>Lead time</Table.HeaderCell>
                    <Table.HeaderCell>Pack size</Table.HeaderCell>
                    <Table.HeaderCell>Pack unit</Table.HeaderCell>
                    <Table.HeaderCell>Supplier</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {rows.map((r) => (
                    <Table.Row key={r.slug}>
                      <Table.Cell className="whitespace-nowrap">{r.name}</Table.Cell>
                      <Table.Cell>
                        <Input
                          size="small"
                          type="number"
                          min={0}
                          aria-label={`Lead time in days for ${r.name}`}
                          placeholder={form.default_lead_time_days ?? "7"}
                          value={r.lead}
                          onChange={(e) => setRow(r.slug, "lead", e.target.value)}
                          className="w-20"
                        />
                      </Table.Cell>
                      <Table.Cell>
                        <Input
                          size="small"
                          type="number"
                          min={r.unit === "g" ? 0.5 : 1}
                          step={r.unit === "g" ? 0.5 : 1}
                          aria-label={`Pack size for ${r.name}`}
                          placeholder="1"
                          value={r.pack}
                          onChange={(e) => setRow(r.slug, "pack", e.target.value)}
                          className="w-20"
                        />
                      </Table.Cell>
                      <Table.Cell>
                        <select
                          aria-label={`Pack unit for ${r.name}`}
                          value={r.unit}
                          onChange={(e) => setRow(r.slug, "unit", e.target.value)}
                          className="rounded-md border border-ui-border-base bg-ui-bg-field px-2 py-1 text-small"
                        >
                          <option value="legacy_pool_units">Legacy pool units</option>
                          <option value="g">Grams</option>
                          <option value="units">Inventory units</option>
                        </select>
                      </Table.Cell>
                      <Table.Cell>
                        <Input
                          size="small"
                          aria-label={`Supplier for ${r.name}`}
                          placeholder={r.name}
                          value={r.supplier}
                          onChange={(e) => setRow(r.slug, "supplier", e.target.value)}
                        />
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </div>
        </Drawer.Body>
        <Drawer.Footer>
          <Drawer.Close asChild>
            <Button variant="secondary" disabled={saving}>
              Cancel
            </Button>
          </Drawer.Close>
          <Button onClick={save} isLoading={saving}>
            Save and rebuild
          </Button>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}
