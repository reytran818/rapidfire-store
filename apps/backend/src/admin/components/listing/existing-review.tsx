import { Button, Checkbox, Input, Label, Text, Textarea, toast } from "@medusajs/ui"
import { useState } from "react"
import {
  applyToProduct,
  ListingApiError,
  type ApplyBody,
  type Generation,
  type Review,
  type Violation,
} from "./api"
import { ConfidenceBadge, FactsTable, LabSuggestions, Section, ViolationList, WarningsList, wordCount } from "./parts"

type Props = {
  productId: string
  generation: Generation
  review: Review
  onApplied: () => void
}

// Review panel for an EXISTING product (the product-page widget, or "update
// it instead" from the new-product page). Every item has a checkbox; only
// ticked items are saved. A human-written description is never replaced
// unless staff explicitly tick the override.
export const ExistingReview = ({ productId, generation, review, onApplied }: Props) => {
  const existing = review.existing
  const generatedCopy = !existing?.description?.trim() || (existing.description_source ?? "").startsWith("generated")
  const [useDescription, setUseDescription] = useState(generatedCopy)
  const [description, setDescription] = useState(review.description.text)
  const [useSubtitle, setUseSubtitle] = useState(!existing?.subtitle?.trim())
  const [subtitle, setSubtitle] = useState(review.subtitle.text)
  const [overwrite, setOverwrite] = useState(false)
  const [attributes, setAttributes] = useState(() => review.attributes.map((a) => ({ ...a })))
  const [photos, setPhotos] = useState(() =>
    generation.images.map((img) => ({ ...img, include: false, alt: review.alt_texts.find((a) => a.image === img.index)?.text ?? "" }))
  )
  const [violations, setViolations] = useState<Violation[]>([])
  const [ackFlags, setAckFlags] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const flagsOnly = violations.length > 0 && violations.every((v) => v.severity === "flag")

  const submit = async () => {
    setError(null)
    const attrs: ApplyBody["attributes"] = {}
    for (const a of attributes.filter((x) => x.selected)) {
      if (a.field === "net_weight") attrs.net_weight = { value: Number(a.proposed), unit: (a.unit as "g" | "fl oz") ?? "g" }
      else if (a.field === "pack_size") attrs.pack_size = Number(a.proposed)
      else if (a.field === "strain_type") attrs.strain_type = a.proposed as "indica" | "sativa" | "hybrid" | "cbd"
      else attrs[a.field] = String(a.proposed)
    }
    const body: ApplyBody = {
      product_id: productId,
      description: useDescription ? description : null,
      subtitle: useSubtitle ? subtitle : null,
      overwrite_human_copy: overwrite,
      attributes: attrs,
      add_images: photos.filter((p) => p.include).map((p) => ({ file_id: p.file_id, alt_text: p.alt.trim() || null })),
      acknowledge_flags: ackFlags,
    }
    setSaving(true)
    try {
      const result = await applyToProduct(generation.id, body)
      const skipped = result.skipped.map((s) => s.reason).join(" ")
      toast.success(`Saved ${result.changes.length} change${result.changes.length === 1 ? "" : "s"}`, skipped ? { description: skipped } : undefined)
      onApplied()
    } catch (e) {
      if (e instanceof ListingApiError) {
        setViolations(e.violations)
        setError(e.message)
      } else {
        setError("Something went wrong. Try again.")
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <div className="flex flex-col gap-y-8">
        <Section title="Description and subtitle">
          <div className="flex flex-col gap-y-2 rounded-lg border p-4">
            <div className="flex items-center gap-x-2">
              <Checkbox id="ex-desc" checked={useDescription} onCheckedChange={(v) => setUseDescription(v === true)} />
              <Label htmlFor="ex-desc" size="small" weight="plus">
                Description
              </Label>
              <Text size="xsmall" className="text-ui-fg-subtle">
                {wordCount(description)} / 90 words
              </Text>
            </div>
            <Textarea aria-label="Description" rows={5} value={description} onChange={(e) => setDescription(e.target.value)} />
            {existing?.description && !generatedCopy && (
              <div className="flex flex-col gap-y-1">
                <Text size="xsmall" className="text-ui-fg-subtle">
                  This product has a description written by a person; it is kept unless you tick the box below.
                </Text>
                <div className="flex items-center gap-x-2">
                  <Checkbox id="ex-overwrite" checked={overwrite} onCheckedChange={(v) => setOverwrite(v === true)} />
                  <Label htmlFor="ex-overwrite" size="small">
                    Replace the human-written description
                  </Label>
                </div>
              </div>
            )}
            {review.description.removed.length > 0 && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                The compliance check removed {review.description.removed.length} sentence(s) from the draft.
              </Text>
            )}
          </div>
          <div className="flex flex-col gap-y-2 rounded-lg border p-4">
            <div className="flex items-center gap-x-2">
              <Checkbox id="ex-sub" checked={useSubtitle} onCheckedChange={(v) => setUseSubtitle(v === true)} />
              <Label htmlFor="ex-sub" size="small" weight="plus">
                Subtitle
              </Label>
              {existing?.subtitle && (
                <Text size="xsmall" className="text-ui-fg-subtle">
                  Now: {existing.subtitle}
                </Text>
              )}
            </div>
            <Input aria-label="Subtitle" value={subtitle} maxLength={255} onChange={(e) => setSubtitle(e.target.value)} />
          </div>
        </Section>

        {attributes.length > 0 && (
          <Section title="Attributes">
            <div className="divide-y rounded-lg border">
              {attributes.map((a, i) => (
                <div key={a.field} className="flex items-start gap-x-3 px-4 py-2">
                  <Checkbox
                    id={`attr-${a.field}`}
                    checked={a.selected}
                    onCheckedChange={(v) => setAttributes((all) => all.map((x, j) => (j === i ? { ...x, selected: v === true } : x)))}
                  />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <Label htmlFor={`attr-${a.field}`} size="small">
                      {a.label}: <span className="font-medium">{a.display}</span>
                      {a.current !== null && a.current !== "" && <span className="text-ui-fg-subtle"> (now {String(a.current)})</span>}
                    </Label>
                    {a.note && (
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {a.note}
                      </Text>
                    )}
                  </div>
                  <ConfidenceBadge value={a.confidence} />
                </div>
              ))}
            </div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Effects are never suggested.
            </Text>
          </Section>
        )}

        <Section title="Photos">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {photos.map((ph, i) => (
              <div key={ph.file_id} className="flex flex-col gap-y-2 rounded-lg border p-3">
                {ph.url && <img src={ph.url} alt={ph.alt || `Photo ${ph.index}`} className="bg-ui-bg-subtle h-32 w-full rounded object-contain" />}
                <div className="flex items-center gap-x-2">
                  <Checkbox
                    id={`ex-photo-${ph.file_id}`}
                    checked={ph.include}
                    onCheckedChange={(v) => setPhotos((all) => all.map((x, j) => (j === i ? { ...x, include: v === true } : x)))}
                  />
                  <Label htmlFor={`ex-photo-${ph.file_id}`} size="small">
                    Add photo {ph.index} to the gallery
                  </Label>
                </div>
                <Input
                  aria-label={`Alt text for photo ${ph.index}`}
                  size="small"
                  value={ph.alt}
                  maxLength={300}
                  onChange={(e) => setPhotos((all) => all.map((x, j) => (j === i ? { ...x, alt: e.target.value } : x)))}
                />
              </div>
            ))}
          </div>
        </Section>
      </div>

      <div className="flex flex-col gap-y-8">
        <Section title="Read from the label">
          <FactsTable facts={review.facts} />
        </Section>
        {review.lab_suggestions.length > 0 && (
          <Section title="Potency on the package">
            <LabSuggestions items={review.lab_suggestions} />
          </Section>
        )}
        <Section title="Compliance warnings">
          <WarningsList warnings={review.warnings} />
        </Section>
        <Section title="Save">
          <ViolationList items={violations} />
          {flagsOnly && (
            <div className="flex items-center gap-x-2">
              <Checkbox id="ex-ack" checked={ackFlags} onCheckedChange={(v) => setAckFlags(v === true)} />
              <Label htmlFor="ex-ack" size="small">
                The label or a certificate backs this wording
              </Label>
            </div>
          )}
          {error && (
            <Text size="small" className="text-ui-fg-error" role="alert">
              {error}
            </Text>
          )}
          <Button onClick={submit} isLoading={saving} disabled={saving}>
            Apply selected
          </Button>
        </Section>
      </div>
    </div>
  )
}
