import { Badge, Button, Checkbox, Input, Label, Select, Text, Textarea, toast } from "@medusajs/ui"
import { useEffect, useMemo, useState } from "react"
import { FeelingsSuggestionControl, useFeelingsSuggestion } from "../lab-data/feelings-suggestion"
import { TagInput } from "../lab-data/tag-input"
import {
  checkDuplicates,
  createDraft,
  ListingApiError,
  type CreateDraftBody,
  type Duplicate,
  type Generation,
  type Review,
  type Violation,
} from "./api"
import {
  ConfidenceBadge,
  FactsTable,
  LabSuggestions,
  Section,
  ViolationList,
  WarningsList,
  wordCount,
} from "./parts"

const NONE = "__none__"
const STRAIN_TYPES = ["indica", "sativa", "hybrid", "cbd"] as const
type StrainType = (typeof STRAIN_TYPES)[number]

function kebab(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
}

function variantTitle(d: number, unit: "oz" | "g" | "unit"): string {
  if (unit === "unit") return d === 1 ? "1 unit" : `${d} units`
  return `${d}${unit}`
}

type Props = {
  generation: Generation
  review: Review
  onCreated: (productId: string) => void
  onUpdateExisting?: (productId: string) => void
  onDiscard?: () => void
  compact?: boolean
}

// Review screen for a NEW product: everything the assistant read and drafted,
// all editable. "Create as draft" makes an unpublished product with no prices
// and no stock; publishing stays a manual step on the product page.
export const DraftEditor = ({ generation, review, onCreated, onUpdateExisting, onDiscard, compact }: Props) => {
  const p = review.proposal
  const categories = review.catalog.categories
  const [title, setTitle] = useState(p.title)
  const [handle, setHandle] = useState(p.handle)
  const [categoryId, setCategoryId] = useState<string>(p.category?.value.id ?? NONE)
  const category = categories.find((c) => c.id === categoryId) ?? null
  const [subcategory, setSubcategory] = useState<string>(p.subcategory?.value ?? NONE)
  const [tier, setTier] = useState<string>(p.tier && p.tier.confidence >= 0.8 ? p.tier.value : NONE)
  const knownBrand = p.brand && !p.brand.is_new ? p.brand.slug : null
  const [brand, setBrand] = useState<string>(knownBrand ?? (p.brand ? "__new__" : NONE))
  const [newBrand, setNewBrand] = useState(p.brand?.is_new ? p.brand.slug : "")
  const [strainType, setStrainType] = useState<string>(p.strain_type && p.strain_type.confidence >= 0.8 ? p.strain_type.value : NONE)
  const [unit, setUnit] = useState(p.sizes.unit)
  const [inventoryMode, setInventoryMode] = useState(p.sizes.inventory_mode)
  const [sizes, setSizes] = useState(() => p.sizes.options.map((o) => ({ d: o.denomination, on: o.selected, seen: o.seen })))
  const [customSize, setCustomSize] = useState("")
  const [netWeight, setNetWeight] = useState(p.sizes.net_weight !== null ? String(p.sizes.net_weight) : "")
  const [netUnit, setNetUnit] = useState<"g" | "fl oz">(p.sizes.net_weight_unit ?? "g")
  const [packSize, setPackSize] = useState(p.sizes.pack_size !== null ? String(p.sizes.pack_size) : "")
  const [subtitle, setSubtitle] = useState(review.subtitle.text)
  const [description, setDescription] = useState(review.description.text)
  const [photos, setPhotos] = useState(() =>
    generation.images.map((img) => ({
      ...img,
      include: true,
      alt: review.alt_texts.find((a) => a.image === img.index)?.text ?? "",
    }))
  )
  const [duplicates, setDuplicates] = useState<Duplicate[]>(review.duplicates)
  const [ackDuplicates, setAckDuplicates] = useState(false)
  const [violations, setViolations] = useState<Violation[]>([])
  const [ackFlags, setAckFlags] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const brandSlug = brand === NONE ? null : brand === "__new__" ? kebab(newBrand) || null : brand

  const feelingsFacts = { title: title.trim(), strain_type: strainType === NONE ? null : strainType, brand: brandSlug, category: category?.name ?? null, lineage: null, subcategory: subcategory === NONE ? null : subcategory }
  const [feelingTerms, setFeelingTerms] = useState<string[]>([])
  const [includeFeelings, setIncludeFeelings] = useState(true)
  const [feelingsEdited, setFeelingsEdited] = useState(false)
  const feelings = useFeelingsSuggestion({ generationId: generation.id, facts: feelingsFacts, empty: feelingTerms.length === 0, active: true, auto: !compact })
  useEffect(() => {
    if (feelingsEdited) return
    if (feelings.data?.terms.length) {
      setFeelingTerms(feelings.data.terms)
      setFeelingsEdited(false)
    } else {
      setFeelingTerms([])
    }
  }, [feelings.data, feelingsEdited])

  // Re-check "does it exist already?" while staff edit the name, brand or handle.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!title.trim()) return
      checkDuplicates({ title, handle, brand_slug: brandSlug })
        .then((r) => setDuplicates(r.duplicates))
        .catch(() => undefined)
    }, 500)
    return () => clearTimeout(timer)
  }, [title, handle, brandSlug])

  const selectedSizes = useMemo(() => sizes.filter((s) => s.on).map((s) => s.d).sort((a, b) => a - b), [sizes])
  const handleTaken = duplicates.some((d) => d.reason === "same_handle")
  const flagsOnly = violations.length > 0 && violations.every((v) => v.severity === "flag")

  const submit = async () => {
    setError(null)
    if (!selectedSizes.length) {
      setError("Pick at least one size.")
      return
    }
    const body: CreateDraftBody = {
      ...(includeFeelings && feelingTerms.length ? { effects: feelingTerms, effects_source: feelingsEdited ? "staff" : "ai_suggested", effects_generation_id: feelings.data?.generation_id ?? undefined } : {}),
      title: title.trim(),
      handle: handle.trim(),
      description,
      subtitle,
      category_id: categoryId === NONE ? null : categoryId,
      brand_slug: brandSlug,
      strain_type: strainType === NONE ? null : (strainType as StrainType),
      subcategory: subcategory === NONE ? null : subcategory,
      tier: tier === NONE ? null : tier,
      sizes: {
        unit,
        inventory_mode: inventoryMode,
        denominations: selectedSizes,
        net_weight: netWeight.trim() && Number(netWeight) > 0 ? Number(netWeight) : null,
        net_weight_unit: netWeight.trim() && Number(netWeight) > 0 ? netUnit : null,
        pack_size: packSize.trim() && Number(packSize) > 0 ? Math.round(Number(packSize)) : null,
      },
      images: photos.filter((ph) => ph.include).map((ph) => ({ file_id: ph.file_id, alt_text: ph.alt.trim() || null })),
      acknowledge_flags: ackFlags,
      acknowledge_duplicates: ackDuplicates,
    }
    setSaving(true)
    try {
      const result = await createDraft(generation.id, body)
      toast.success("Draft product created", { description: "Unpublished. Set prices, stock and lab data before publishing." })
      onCreated(result.product_id)
    } catch (e) {
      if (e instanceof ListingApiError) {
        setViolations(e.violations)
        if (e.duplicates.length) setDuplicates(e.duplicates)
        setError(e.message)
      } else {
        setError("Something went wrong. Try again.")
      }
    } finally {
      setSaving(false)
    }
  }

  const grid = compact ? "grid grid-cols-1 gap-6" : "grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]"

  return (
    <div className={grid}>
      <div className="flex flex-col gap-y-8">
        {!review.is_product_packaging && (
          <Text className="text-ui-fg-error">These photos do not look like packaged cannabis product. Check them before creating anything.</Text>
        )}

        <Section title="Photos">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {photos.map((ph, i) => (
              <div key={ph.file_id} className="flex flex-col gap-y-2 rounded-lg border p-3">
                {ph.url ? (
                  <img src={ph.url} alt={ph.alt || `Photo ${ph.index}`} className="bg-ui-bg-subtle h-40 w-full rounded object-contain" />
                ) : null}
                <div className="flex items-center gap-x-2">
                  <Checkbox
                    id={`gallery-${ph.file_id}`}
                    checked={ph.include}
                    onCheckedChange={(v) => setPhotos((all) => all.map((x, j) => (j === i ? { ...x, include: v === true } : x)))}
                  />
                  <Label htmlFor={`gallery-${ph.file_id}`} size="small">
                    Photo {ph.index}: add to the product gallery
                  </Label>
                </div>
                <Label htmlFor={`alt-${ph.file_id}`} size="xsmall" className="text-ui-fg-subtle">
                  Alt text ({ph.alt.length}/125)
                </Label>
                <Input
                  id={`alt-${ph.file_id}`}
                  size="small"
                  value={ph.alt}
                  maxLength={300}
                  onChange={(e) => setPhotos((all) => all.map((x, j) => (j === i ? { ...x, alt: e.target.value } : x)))}
                />
              </div>
            ))}
          </div>
        </Section>

        <Section title="Product">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-y-1">
              <Label htmlFor="la-title" size="small" weight="plus">
                Title
              </Label>
              <Input id="la-title" value={title} onChange={(e) => setTitle(e.target.value)} />
              <Text size="xsmall" className="text-ui-fg-subtle">
                The store's titles are the strain or flavour name; the brand is shown separately.
              </Text>
              {title === p.title && review.title_violations.length > 0 && (
                <ViolationList items={review.title_violations.map((v) => ({ ...v, field: "title" }))} />
              )}
            </div>
            <div className="flex flex-col gap-y-1">
              <Label htmlFor="la-handle" size="small" weight="plus">
                Handle
              </Label>
              <Input id="la-handle" value={handle} onChange={(e) => setHandle(kebab(e.target.value) || e.target.value)} aria-invalid={handleTaken} />
              {handleTaken && (
                <Text size="xsmall" className="text-ui-fg-error">
                  This handle is already used.
                </Text>
              )}
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus">
                Category {p.category && <ConfidenceBadge value={p.category.confidence} />}
              </Label>
              <Select
                value={categoryId}
                onValueChange={(v) => {
                  setCategoryId(v)
                  setSubcategory(NONE)
                  setTier(NONE)
                }}
              >
                <Select.Trigger aria-label="Category">
                  <Select.Value placeholder="Choose a category" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={NONE}>No category</Select.Item>
                  {categories.map((c) => (
                    <Select.Item key={c.id} value={c.id}>
                      {c.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
              {p.category && (
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {p.category.reason}
                </Text>
              )}
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus">
                Format {p.subcategory && <ConfidenceBadge value={p.subcategory.confidence} />}
              </Label>
              <Select value={subcategory} onValueChange={setSubcategory} disabled={!category}>
                <Select.Trigger aria-label="Format">
                  <Select.Value placeholder="Choose a format" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={NONE}>None</Select.Item>
                  {(category?.subcategories ?? []).map((s) => (
                    <Select.Item key={s.slug} value={s.slug}>
                      {s.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus">
                Brand {p.brand && <ConfidenceBadge value={p.brand.confidence} />}
              </Label>
              <Select value={brand} onValueChange={setBrand}>
                <Select.Trigger aria-label="Brand">
                  <Select.Value placeholder="Choose a brand" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={NONE}>No brand</Select.Item>
                  <Select.Item value="__new__">New brand...</Select.Item>
                  {review.catalog.brands.map((b) => (
                    <Select.Item key={b.slug} value={b.slug}>
                      {b.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
              {brand === "__new__" && (
                <Input aria-label="New brand slug" size="small" placeholder="brand-slug" value={newBrand} onChange={(e) => setNewBrand(e.target.value)} />
              )}
              {p.brand && (
                <Text size="xsmall" className="text-ui-fg-subtle">
                  Printed "{p.brand.as_printed}"{p.brand.is_new ? "; not in the store yet." : "."}
                </Text>
              )}
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus">
                Strain type {p.strain_type && <ConfidenceBadge value={p.strain_type.confidence} />}
              </Label>
              <Select value={strainType} onValueChange={setStrainType}>
                <Select.Trigger aria-label="Strain type">
                  <Select.Value placeholder="Not printed" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={NONE}>Not set</Select.Item>
                  {STRAIN_TYPES.map((s) => (
                    <Select.Item key={s} value={s}>
                      {s === "cbd" ? "CBD" : s.charAt(0).toUpperCase() + s.slice(1)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
              <Text size="xsmall" className="text-ui-fg-subtle">
                {p.strain_type ? `Printed "${p.strain_type.as_printed}". ` : "Not printed on the package. "}A classification only, never an effect.
              </Text>
            </div>
            {category && category.tiers.length > 0 && (
              <div className="flex flex-col gap-y-1">
                <Label size="small" weight="plus">
                  Tier label {p.tier && <ConfidenceBadge value={p.tier.confidence} />}
                </Label>
                <Select value={tier} onValueChange={setTier}>
                  <Select.Trigger aria-label="Tier label">
                    <Select.Value placeholder="None" />
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value={NONE}>None</Select.Item>
                    {category.tiers.map((t) => (
                      <Select.Item key={t.slug} value={t.slug}>
                        {t.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select>
              </div>
            )}
          </div>
        </Section>

        <Section title="Sizes">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus">
                Sold by
              </Label>
              <Select
                value={unit}
                onValueChange={(v) => {
                  const next = v as "oz" | "g" | "unit"
                  setUnit(next)
                  setInventoryMode(next === "unit" ? "shared" : "by_denomination")
                  setSizes(
                    (next === "oz" ? [0.125, 0.25, 0.5, 1] : next === "g" ? [1, 3, 7] : [1, 3, 5]).map((d, i) => ({ d, on: i === 0, seen: false }))
                  )
                }}
              >
                <Select.Trigger aria-label="Sold by">
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="oz">Ounce fractions (flower)</Select.Item>
                  <Select.Item value="g">Grams (loose extracts)</Select.Item>
                  <Select.Item value="unit">Units (packaged goods)</Select.Item>
                </Select.Content>
              </Select>
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus">
                Stock
              </Label>
              <Select value={inventoryMode} onValueChange={(v) => setInventoryMode(v as "shared" | "by_denomination")}>
                <Select.Trigger aria-label="Stock model">
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="shared">One shared pool (sizes draw from it)</Select.Item>
                  <Select.Item value="by_denomination">Separate stock per size</Select.Item>
                </Select.Content>
              </Select>
            </div>
          </div>
          <fieldset className="flex flex-wrap gap-3" aria-label="Sizes to create">
            {sizes.map((s, i) => (
              <div key={s.d} className="flex items-center gap-x-2 rounded-md border px-3 py-2">
                <Checkbox
                  id={`size-${s.d}`}
                  checked={s.on}
                  onCheckedChange={(v) => setSizes((all) => all.map((x, j) => (j === i ? { ...x, on: v === true } : x)))}
                />
                <Label htmlFor={`size-${s.d}`} size="small">
                  {variantTitle(s.d, unit)}
                </Label>
                {s.seen && (
                  <Badge size="2xsmall" color="green">
                    on package
                  </Badge>
                )}
              </div>
            ))}
            <div className="flex items-center gap-x-2">
              <Input
                aria-label="Add a size"
                size="small"
                className="w-24"
                placeholder={unit === "unit" ? "10" : unit === "g" ? "0.5" : "2"}
                value={customSize}
                onChange={(e) => setCustomSize(e.target.value)}
              />
              <Button
                size="small"
                variant="secondary"
                type="button"
                onClick={() => {
                  const d = Number(customSize)
                  if (d > 0 && !sizes.some((s) => s.d === d)) {
                    setSizes((all) => [...all, { d, on: true, seen: false }].sort((a, b) => a.d - b.d))
                  }
                  setCustomSize("")
                }}
              >
                Add size
              </Button>
            </div>
          </fieldset>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-y-1">
              <Label htmlFor="la-netweight" size="small" weight="plus">
                Net weight per package
              </Label>
              <div className="flex gap-x-2">
                <Input id="la-netweight" value={netWeight} onChange={(e) => setNetWeight(e.target.value)} inputMode="decimal" />
                <Select value={netUnit} onValueChange={(v) => setNetUnit(v as "g" | "fl oz")}>
                  <Select.Trigger aria-label="Net weight unit" className="w-24">
                    <Select.Value />
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="g">g</Select.Item>
                    <Select.Item value="fl oz">fl oz</Select.Item>
                  </Select.Content>
                </Select>
              </div>
            </div>
            <div className="flex flex-col gap-y-1">
              <Label htmlFor="la-pack" size="small" weight="plus">
                Pack size
              </Label>
              <Input id="la-pack" value={packSize} onChange={(e) => setPackSize(e.target.value)} inputMode="numeric" />
            </div>
          </div>
          {p.sizes.notes.map((n) => (
            <Text key={n} size="small" className="text-ui-fg-subtle">
              {n}
            </Text>
          ))}
        </Section>

        <Section title="Feelings">
          <div className="flex items-center gap-x-2">
            <Checkbox id={`include-feelings-${generation.id}`} checked={includeFeelings} onCheckedChange={(v) => setIncludeFeelings(v === true)} />
            <Label htmlFor={`include-feelings-${generation.id}`}>{feelingsEdited ? "Feelings (staff edited)" : "Feelings (AI suggested)"}</Label>
          </div>
          <Label htmlFor={`feelings-${generation.id}`} size="small">Review feelings</Label>
          <TagInput id={`feelings-${generation.id}`} value={feelingTerms} onChange={(terms) => { setFeelingTerms(terms); setFeelingsEdited(true) }} suggestions={[]} placeholder={feelingTerms.length ? "Add a feeling" : "No feelings suggested yet"} />
          <FeelingsSuggestionControl suggestion={feelings} empty={feelingTerms.length === 0} onSuggest={() => setFeelingsEdited(false)} />
        </Section>

        <Section title="Copy">
          <div className="flex flex-col gap-y-1">
            <Label htmlFor="la-subtitle" size="small" weight="plus">
              Subtitle
            </Label>
            <Input id="la-subtitle" value={subtitle} maxLength={255} onChange={(e) => setSubtitle(e.target.value)} />
          </div>
          <div className="flex flex-col gap-y-1">
            <div className="flex items-center justify-between">
              <Label htmlFor="la-description" size="small" weight="plus">
                Description
              </Label>
              <Text size="xsmall" className={wordCount(description) > 90 ? "text-ui-fg-error" : "text-ui-fg-subtle"}>
                {wordCount(description)} / 90 words
              </Text>
            </div>
            <Textarea id="la-description" rows={6} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          {(review.description.removed.length > 0 || review.description.fallback_used) && (
            <details className="rounded-lg border px-4 py-2">
              <summary className="cursor-pointer">
                <Text size="small" as="span">
                  The compliance check removed {review.description.removed.length} sentence
                  {review.description.removed.length === 1 ? "" : "s"}
                  {review.description.fallback_used ? " and used a plain description" : ""}
                </Text>
              </summary>
              <ul className="mt-2 flex flex-col gap-y-1">
                {review.description.removed.map((r, i) => (
                  <li key={i}>
                    <Text size="small" className="text-ui-fg-subtle">
                      "{r.sentence}" {r.violations.length ? `(${r.violations.map((v) => v.message).join(" ")})` : "(over 90 words)"}
                    </Text>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Section>
      </div>

      <div className="flex flex-col gap-y-8">
        <Section title="Read from the label">
          <FactsTable facts={review.facts} />
          {review.notes && (
            <Text size="small" className="text-ui-fg-subtle">
              Note: {review.notes}
            </Text>
          )}
        </Section>
        {review.lab_suggestions.length > 0 && (
          <Section title="Potency on the package">
            <LabSuggestions items={review.lab_suggestions} />
          </Section>
        )}
        <Section title="Compliance warnings">
          <WarningsList warnings={review.warnings} />
        </Section>

        {duplicates.length > 0 && (
          <Section title="This may already exist">
            <ul className="flex flex-col gap-y-2">
              {duplicates.map((d) => (
                <li key={d.product_id} className="flex items-center justify-between gap-x-2 rounded-lg border px-3 py-2">
                  <div className="min-w-0">
                    <Text size="small" weight="plus" className="truncate">
                      {d.title}
                    </Text>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {d.message} ({d.status})
                    </Text>
                  </div>
                  {onUpdateExisting && (
                    <Button size="small" variant="secondary" onClick={() => onUpdateExisting(d.product_id)}>
                      Update it instead
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {!handleTaken && (
              <div className="flex items-center gap-x-2">
                <Checkbox id="la-ack-dup" checked={ackDuplicates} onCheckedChange={(v) => setAckDuplicates(v === true)} />
                <Label htmlFor="la-ack-dup" size="small">
                  This is a different product; create it anyway
                </Label>
              </div>
            )}
          </Section>
        )}

        <Section title="Create">
          <Text size="small" className="text-ui-fg-subtle">
            Creates an unpublished draft with no prices and no stock. Before publishing, set a price for every size, enter
            stock, add lab data from the certificate and review the warnings above.
          </Text>
          <ViolationList items={violations} />
          {flagsOnly && (
            <div className="flex items-center gap-x-2">
              <Checkbox id="la-ack-flags" checked={ackFlags} onCheckedChange={(v) => setAckFlags(v === true)} />
              <Label htmlFor="la-ack-flags" size="small">
                The label or a certificate backs this wording
              </Label>
            </div>
          )}
          {error && (
            <Text size="small" className="text-ui-fg-error" role="alert">
              {error}
            </Text>
          )}
          <div className="flex flex-wrap gap-2">
            <Button onClick={submit} isLoading={saving} disabled={saving || handleTaken}>
              Create as draft
            </Button>
            {onDiscard && (
              <Button variant="secondary" onClick={onDiscard} disabled={saving}>
                Discard
              </Button>
            )}
          </div>
          <Text size="xsmall" className="text-ui-fg-muted">
            Reading cost ${generation.usage.cost_usd.toFixed(3)} ({generation.served_model ?? generation.model}).
          </Text>
        </Section>
      </div>
    </div>
  )
}
