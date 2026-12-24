import { Alert, Badge, Button, Checkbox, Input, Label, Select, Table, Text } from "@medusajs/ui"
import { useEffect, useMemo, useState } from "react"
import { FIELD_LABELS, formatValue } from "../../lib/lab-format"
import type { Issue, LabFieldName, LabValue } from "../../lib/lab-types"
import type { CoaExtraction, CoaPreview, CoaWarning, PreviewField } from "./coa-api"
import { TagInput } from "./tag-input"

// Side-by-side review of one certificate reading: for each field the reader
// can fill, what the certificate says (as printed, page, confidence), what is
// stored now, and what will be saved (editable). Nothing is saved until the
// person presses the save button; only ticked rows are sent.

type Draft = { checked: boolean; text: string; list: string[] }

const PANEL_LABEL: Record<string, string> = {
  overall: "Overall",
  pesticides: "Pesticides",
  heavy_metals: "Heavy metals",
  microbials: "Microbials",
  mycotoxins: "Mycotoxins",
  residual_solvents: "Residual solvents",
  moisture: "Moisture",
}

function toText(value: LabValue): string {
  if (value === null || value === undefined || Array.isArray(value)) {
    return ""
  }
  return String(value)
}

function initialDrafts(preview: CoaPreview): Record<string, Draft> {
  return Object.fromEntries(
    preview.fields.map((f) => [
      f.field,
      { checked: f.selected, text: toText(f.proposed), list: Array.isArray(f.proposed) ? f.proposed : [] },
    ])
  )
}

export const ConfidenceBadge = ({ value }: { value: number }) => {
  const pct = Math.round(value * 100)
  const color = value >= 0.9 ? "green" : value >= 0.8 ? "blue" : "orange"
  const label = value >= 0.9 ? "High" : value >= 0.8 ? "Good" : "Low"
  return (
    <Badge size="2xsmall" color={color} title={`The reader is ${pct}% sure this is what is printed`}>
      {label} {pct}%
    </Badge>
  )
}

export const WarningList = ({ warnings }: { warnings: CoaWarning[] }) => {
  const critical = warnings.filter((w) => w.severity === "critical")
  const normal = warnings.filter((w) => w.severity === "warning")
  const info = warnings.filter((w) => w.severity === "info")
  return (
    <div className="flex flex-col gap-y-2">
      {critical.map((w, i) => (
        <Alert key={`c${i}`} variant="error">
          {w.message}
        </Alert>
      ))}
      {normal.length > 0 && (
        <Alert variant="warning">
          <ul className="list-disc pl-4">
            {normal.map((w, i) => (
              <li key={`w${i}`}>{w.message}</li>
            ))}
          </ul>
        </Alert>
      )}
      {info.length > 0 && (
        <ul className="text-ui-fg-subtle list-disc pl-5 text-xs">
          {info.map((w, i) => (
            <li key={`i${i}`}>{w.message}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

const ReadingSummary = ({ extraction }: { extraction: CoaExtraction }) => {
  const reading = extraction.extraction
  if (!reading) {
    return null
  }
  const item = (label: string, value: string | null | undefined, page?: number | null) =>
    value ? (
      <div className="flex flex-col">
        <Text size="xsmall" className="text-ui-fg-subtle">
          {label}
        </Text>
        <Text size="small">
          {value}
          {page ? <span className="text-ui-fg-muted"> (p. {page})</span> : null}
        </Text>
      </div>
    ) : null
  const panels = Object.entries(reading.safety ?? {}).filter(([, panel]) => panel)
  return (
    <div className="bg-ui-bg-subtle flex flex-col gap-y-3 rounded-lg px-4 py-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {item("Sample on the COA", reading.sample_name?.value, reading.sample_name?.page)}
        {item("Batch / lot", reading.batch_id?.value, reading.batch_id?.page)}
        {item("Lab", reading.lab_name?.value, reading.lab_name?.page)}
        {item("Lab licence", reading.lab_license_number?.value, reading.lab_license_number?.page)}
        {item("Sample type", reading.sample_type?.value, reading.sample_type?.page)}
        {item("Tested", reading.date_tested?.as_printed, reading.date_tested?.page)}
      </div>
      {panels.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <Text size="xsmall" className="text-ui-fg-subtle mr-1">
            Safety panels:
          </Text>
          {panels.map(([key, panel]) => (
            <Badge
              key={key}
              size="2xsmall"
              color={panel!.result === "pass" ? "green" : panel!.result === "fail" ? "red" : "grey"}
            >
              {PANEL_LABEL[key] ?? key}: {panel!.result === "not_tested" ? "not tested" : panel!.result}
            </Badge>
          ))}
        </div>
      )}
      <Text size="xsmall" className="text-ui-fg-muted">
        Read by {extraction.served_model ?? extraction.model}
        {extraction.served_model && extraction.served_model !== extraction.model ? ` (fallback from ${extraction.model})` : ""}
        {` · about $${extraction.usage.cost_usd.toFixed(3)}`}
        {/* Local development storage gives http URLs on the wrong port; only link public https copies. */}
        {extraction.file.url?.startsWith("https://") ? (
          <>
            {" · "}
            <a href={extraction.file.url} target="_blank" rel="noopener noreferrer" className="text-ui-fg-interactive">
              open the uploaded file
            </a>
          </>
        ) : null}
      </Text>
    </div>
  )
}

type Props = {
  extraction: CoaExtraction
  preview: CoaPreview
  productTitle: string
  terpeneSuggestions: string[]
  applying: boolean
  issues: Issue[]
  onApply: (values: Partial<Record<LabFieldName, LabValue>>, acknowledgeCritical: boolean) => void
  onCancel?: () => void
}

export const CoaReview = ({
  extraction,
  preview,
  productTitle,
  terpeneSuggestions,
  applying,
  issues,
  onApply,
  onCancel,
}: Props) => {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => initialDrafts(preview))
  const [acknowledged, setAcknowledged] = useState(false)

  useEffect(() => {
    setDrafts(initialDrafts(preview))
    setAcknowledged(false)
  }, [preview])

  const update = (field: string, patch: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [field]: { ...current[field], ...patch } }))

  const values = useMemo(() => {
    const out: Partial<Record<LabFieldName, LabValue>> = {}
    for (const f of preview.fields) {
      const draft = drafts[f.field]
      if (!draft?.checked) {
        continue
      }
      if (f.field === "terpenes") {
        if (draft.list.length) out.terpenes = draft.list
      } else if (draft.text.trim() !== "") {
        out[f.field] = draft.text.trim()
      }
    }
    return out
  }, [drafts, preview.fields])

  const count = Object.keys(values).length
  const blocked = preview.has_critical && !acknowledged
  const issueFor = (field: string) => issues.find((i) => i.field === field)?.message

  const editor = (f: PreviewField) => {
    const draft = drafts[f.field]
    const id = `coa-${extraction.id}-${f.field}`
    if (f.field === "terpenes") {
      return (
        <TagInput
          id={id}
          value={draft.list}
          onChange={(list) => update(f.field, { list })}
          suggestions={terpeneSuggestions}
          placeholder="limonene"
        />
      )
    }
    if (f.field === "potency_unit") {
      return (
        <Select size="small" value={draft.text || "percent"} onValueChange={(text) => update(f.field, { text })}>
          <Select.Trigger id={id} aria-label="Potency unit to save">
            <Select.Value />
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="percent">Percent (%)</Select.Item>
            <Select.Item value="mg">Milligrams (mg)</Select.Item>
          </Select.Content>
        </Select>
      )
    }
    return (
      <Input
        id={id}
        size="small"
        aria-label={`${FIELD_LABELS[f.field]} to save`}
        type={f.field === "lab_tested_at" ? "date" : "text"}
        value={draft.text}
        onChange={(e) => update(f.field, { text: e.target.value })}
      />
    )
  }

  return (
    <div className="flex flex-col gap-y-4">
      <ReadingSummary extraction={extraction} />
      <WarningList warnings={preview.warnings} />

      {preview.fields.length === 0 ? (
        <Alert variant="info">Nothing on this certificate can be filled in automatically. Enter the values by hand.</Alert>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell className="w-8">
                  <span className="sr-only">Save</span>
                </Table.HeaderCell>
                <Table.HeaderCell>Field</Table.HeaderCell>
                <Table.HeaderCell>On the certificate</Table.HeaderCell>
                <Table.HeaderCell>Confidence</Table.HeaderCell>
                <Table.HeaderCell>Now on {productTitle}</Table.HeaderCell>
                <Table.HeaderCell className="min-w-[220px]">Will be saved</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {preview.fields.map((f) => {
                const draft = drafts[f.field]
                const error = issueFor(f.field) ?? f.errors[0]
                return (
                  <Table.Row key={f.field} className="align-top">
                    <Table.Cell className="pt-3">
                      <Checkbox
                        checked={draft?.checked ?? false}
                        aria-label={`Save ${FIELD_LABELS[f.field]}`}
                        onCheckedChange={(checked) => update(f.field, { checked: checked === true })}
                      />
                    </Table.Cell>
                    <Table.Cell className="py-2">
                      <Text size="small" weight="plus">
                        {FIELD_LABELS[f.field]}
                      </Text>
                      {!f.changed && (
                        <Text size="xsmall" className="text-ui-fg-muted">
                          Same as now
                        </Text>
                      )}
                    </Table.Cell>
                    <Table.Cell className="max-w-[320px] py-2">
                      {f.link && (
                        <div className="mb-1 flex flex-wrap items-center gap-1">
                          <Text size="small" weight="plus">
                            Goes to {f.link.host}
                          </Text>
                          <Badge size="2xsmall" color={f.link.known_lab ? "green" : "orange"}>
                            {f.link.known_lab ? "Known lab website" : "Not a known lab website"}
                          </Badge>
                        </div>
                      )}
                      <Text size="small" className="break-words">
                        {f.as_printed || formatValue(f.field, f.proposed)}
                      </Text>
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {f.source}
                        {f.page ? `, page ${f.page}` : ""}
                      </Text>
                      {f.notes.map((note, i) => (
                        <Text key={i} size="xsmall" className="text-ui-fg-subtle">
                          {note}
                        </Text>
                      ))}
                    </Table.Cell>
                    <Table.Cell className="py-2">
                      <ConfidenceBadge value={f.confidence} />
                    </Table.Cell>
                    <Table.Cell className="py-2">
                      <Text size="small" className="text-ui-fg-subtle break-words">
                        {formatValue(f.field, f.current)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell className="py-2">
                      {editor(f)}
                      {error && (
                        <Text size="xsmall" className="text-ui-fg-error mt-1">
                          {error}
                        </Text>
                      )}
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table>
        </div>
      )}

      {preview.has_critical && (
        <div className="flex items-start gap-x-2">
          <Checkbox
            id={`coa-ack-${extraction.id}`}
            checked={acknowledged}
            onCheckedChange={(checked) => setAcknowledged(checked === true)}
          />
          <Label htmlFor={`coa-ack-${extraction.id}`} size="small">
            I have read the red warning above and still want to save the ticked values.
          </Label>
        </div>
      )}

      <div className="flex items-center justify-end gap-x-2">
        {onCancel && (
          <Button variant="secondary" size="small" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button
          size="small"
          isLoading={applying}
          disabled={count === 0 || blocked}
          onClick={() => onApply(values, acknowledged)}
        >
          {count === 0 ? "Tick the values to save" : `Save ${count} value${count === 1 ? "" : "s"}`}
        </Button>
      </div>
    </div>
  )
}
