import { ArrowDownTray, ArrowUturnLeft, CheckCircleSolid, ExclamationCircle } from "@medusajs/icons"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  FocusModal,
  Heading,
  Table,
  Text,
  toast,
  usePrompt,
} from "@medusajs/ui"
import { useMemo, useRef, useState, type DragEvent } from "react"
import {
  applyImport,
  downloadTemplate,
  LabApiError,
  previewImport,
  rollbackImport,
} from "../../lib/lab-api"
import { FIELD_LABELS, formatValue } from "../../lib/lab-format"
import type { ApplyResponse, FieldChange, PreviewResponse, PreviewRow } from "../../lib/lab-types"

type Step = "choose" | "preview" | "result"
type Filter = "all" | "ready" | "errors" | "unmatched" | "warnings" | "no_change"

const PAGE_SIZE = 25
// The framework's default JSON body limit is 100 kb.
const MAX_BODY_CHARS = 95_000
const MAX_FILE_BYTES = 5 * 1024 * 1024

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function encodeFile(file: File) {
  if (file.size > MAX_FILE_BYTES) {
    throw new LabApiError("That file is larger than 5 MB. Split it into smaller files.", 0)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const plain = toBase64(bytes)
  if (plain.length <= MAX_BODY_CHARS) {
    return { content: plain, encoding: "base64" as const }
  }
  if (typeof CompressionStream !== "undefined") {
    const packed = toBase64(await gzip(bytes))
    if (packed.length <= MAX_BODY_CHARS) {
      return { content: packed, encoding: "gzip+base64" as const }
    }
  }
  throw new LabApiError(
    "The file is too large to upload in one go. Split it into smaller files (a few hundred rows each) and try again.",
    0
  )
}

const ChangeLine = ({ change, placeholder }: { change: FieldChange; placeholder: boolean }) => {
  const zeroBefore = placeholder && change.before === 0 && change.field.startsWith("thc")
  return (
    <div className="text-ui-fg-base text-xs leading-5">
      <span className="text-ui-fg-subtle">{FIELD_LABELS[change.field]}: </span>
      <span className="text-ui-fg-muted line-through">
        {zeroBefore ? "not entered" : formatValue(change.field, change.before)}
      </span>{" "}
      <span aria-hidden="true">{"→"}</span>
      <span className="sr-only"> changes to </span>{" "}
      {change.action === "clear" ? (
        <span className="text-ui-fg-error font-medium">erase</span>
      ) : (
        <span className="font-medium">{formatValue(change.field, change.after)}</span>
      )}
    </div>
  )
}

const STATUS_BADGE: Record<PreviewRow["status"], { label: string; color: "green" | "red" | "orange" | "grey" }> = {
  ready: { label: "Ready", color: "green" },
  no_change: { label: "No change", color: "grey" },
  error: { label: "Error", color: "red" },
  unmatched: { label: "Not found", color: "orange" },
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const UploadModal = ({ open, onOpenChange }: Props) => {
  const queryClient = useQueryClient()
  const dialog = usePrompt()
  const inputRef = useRef<HTMLInputElement>(null)
  const [step, setStep] = useState<Step>("choose")
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<PreviewResponse | null>(null)
  const [included, setIncluded] = useState<Set<number>>(new Set())
  const [filter, setFilter] = useState<Filter>("all")
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<ApplyResponse | null>(null)

  const reset = () => {
    setStep("choose")
    setError(null)
    setPreview(null)
    setIncluded(new Set())
    setFilter("all")
    setPage(0)
    setResult(null)
  }

  const close = (next: boolean) => {
    onOpenChange(next)
    if (!next) {
      setTimeout(reset, 200)
    }
  }

  const previewMutation = useMutation({
    mutationFn: async (file: File) => {
      const encoded = await encodeFile(file)
      return previewImport({ file_name: file.name, ...encoded })
    },
    onSuccess: (data) => {
      setPreview(data)
      setIncluded(new Set(data.rows.filter((row) => row.status === "ready").map((row) => row.row)))
      setFilter("all")
      setPage(0)
      setStep("preview")
      setError(null)
    },
    onError: (e) => setError(e instanceof Error ? e.message : "The file could not be read."),
  })

  const applyMutation = useMutation({
    mutationFn: () => applyImport({ import_id: preview!.import_id, rows: [...included].sort((a, b) => a - b) }),
    onSuccess: (data) => {
      setResult(data)
      setStep("result")
      queryClient.invalidateQueries({ queryKey: ["lab-data"] })
    },
    onError: (e) => setError(e instanceof Error ? e.message : "The import failed. Nothing was changed."),
  })

  const rollbackMutation = useMutation({
    mutationFn: () => rollbackImport(result!.import_id),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["lab-data"] })
      toast.success("Import rolled back", {
        description: `${data.restored + data.profiles_removed} product${data.restored + data.profiles_removed === 1 ? "" : "s"} put back as before.`,
      })
      close(false)
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Roll back failed"),
  })

  const handleFile = (file: File | undefined | null) => {
    if (!file) {
      return
    }
    setError(null)
    if (/\.xls$/i.test(file.name)) {
      setError("Old .xls files are not supported. In Excel choose File > Save As > Excel Workbook (.xlsx) or CSV.")
      return
    }
    if (!/\.(csv|xlsx|tsv|txt)$/i.test(file.name)) {
      setError("Choose a .csv or .xlsx file.")
      return
    }
    previewMutation.mutate(file)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    handleFile(event.dataTransfer.files?.[0])
  }

  const rows = preview?.rows ?? []
  const visible = useMemo(() => {
    switch (filter) {
      case "ready":
        return rows.filter((r) => r.status === "ready")
      case "errors":
        return rows.filter((r) => r.status === "error")
      case "unmatched":
        return rows.filter((r) => r.status === "unmatched")
      case "warnings":
        return rows.filter((r) => r.warnings.length > 0)
      case "no_change":
        return rows.filter((r) => r.status === "no_change")
      default:
        return rows
    }
  }, [rows, filter])
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const pageRows = visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const selectable = visible.filter((r) => r.status === "ready")
  const allSelected = selectable.length > 0 && selectable.every((r) => included.has(r.row))

  const toggle = (row: number, on: boolean) =>
    setIncluded((current) => {
      const next = new Set(current)
      if (on) next.add(row)
      else next.delete(row)
      return next
    })

  const confirmApply = async () => {
    const ok = await dialog({
      title: `Apply ${included.size} row${included.size === 1 ? "" : "s"}?`,
      description:
        "This saves the lab data shown in the preview to those products. Rows with errors are never saved. You can undo the whole import afterwards from the import history.",
      confirmText: "Apply",
      cancelText: "Keep reviewing",
      variant: "confirmation",
    })
    if (ok) {
      setError(null)
      applyMutation.mutate()
    }
  }

  const confirmRollback = async () => {
    const ok = await dialog({
      title: "Roll back this import?",
      description:
        "Values changed by this import go back to what they were. Anything edited by hand since the import is left alone.",
      confirmText: "Roll back",
      cancelText: "Cancel",
      variant: "danger",
    })
    if (ok) {
      rollbackMutation.mutate()
    }
  }

  const counts = preview?.counts
  const tabs: Array<{ key: Filter; label: string; count: number }> = counts
    ? [
        { key: "all", label: "All", count: counts.total },
        { key: "ready", label: "Ready", count: counts.ready },
        { key: "errors", label: "Errors", count: counts.with_errors },
        { key: "unmatched", label: "Not found", count: counts.unmatched },
        { key: "warnings", label: "Warnings", count: counts.with_warnings },
        { key: "no_change", label: "No change", count: counts.no_change },
      ]
    : []

  return (
    <FocusModal open={open} onOpenChange={close}>
      <FocusModal.Content>
        <FocusModal.Header>
          <FocusModal.Title>Bulk upload lab data</FocusModal.Title>
          <FocusModal.Description className="sr-only">
            Upload a spreadsheet, review the changes, then apply them.
          </FocusModal.Description>
          <Text size="small" className="text-ui-fg-muted">
            {step === "choose" && "Step 1 of 3: choose a file"}
            {step === "preview" && "Step 2 of 3: review changes"}
            {step === "result" && "Step 3 of 3: done"}
          </Text>
        </FocusModal.Header>

        <FocusModal.Body className="flex flex-col gap-y-4 overflow-y-auto p-6 [&>*]:shrink-0">
          {error && (
            <Alert variant="error" dismissible onClick={() => setError(null)}>
              {error}
            </Alert>
          )}

          {step === "choose" && (
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-y-6">
              <div
                role="button"
                tabIndex={0}
                aria-label="Drop a CSV or Excel file here, or press Enter to choose one"
                className={`flex cursor-pointer flex-col items-center gap-y-2 rounded-lg border-2 border-dashed px-6 py-12 text-center transition-colors ${
                  dragging ? "border-ui-border-interactive bg-ui-bg-highlight" : "border-ui-border-strong bg-ui-bg-subtle"
                }`}
                onClick={() => inputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    inputRef.current?.click()
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
              >
                <Text weight="plus">
                  {previewMutation.isPending ? "Reading the file..." : "Drag a CSV or Excel file here"}
                </Text>
                <Text size="small" className="text-ui-fg-subtle">
                  or click to choose a .csv or .xlsx file. Nothing is saved until you review it and press Apply.
                </Text>
                <input
                  ref={inputRef}
                  type="file"
                  accept=".csv,.xlsx,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="sr-only"
                  data-testid="lab-upload-input"
                  onChange={(e) => {
                    handleFile(e.target.files?.[0])
                    e.target.value = ""
                  }}
                />
              </div>

              <div className="flex flex-col gap-y-3">
                <Heading level="h3" className="text-sm">
                  Start from a template
                </Heading>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={() => downloadTemplate(false).catch((e) => toast.error(e.message))}
                  >
                    <ArrowDownTray /> Blank template
                  </Button>
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={() => downloadTemplate(true).catch((e) => toast.error(e.message))}
                  >
                    <ArrowDownTray /> Current data (to edit and re-upload)
                  </Button>
                </div>
                <ul className="text-ui-fg-subtle list-disc space-y-1 pl-5 text-sm">
                  <li>
                    Each row is one product. Products are found by <code>handle</code>, then{" "}
                    <code>legacy_id</code>, then <code>sku</code>. Do not edit the product title, category or
                    expected unit columns; they are only there to help you find rows.
                  </li>
                  <li>Fill in the lab columns from the COA. An empty cell leaves that value as it is.</li>
                  <li>
                    Type <code>CLEAR</code> in a cell to erase a saved value.
                  </li>
                  <li>
                    Use <code>percent</code> columns for flower, vapes and concentrates and <code>mg</code>{" "}
                    columns for edibles and tinctures.
                  </li>
                  <li>
                    Write effects and terpenes as a list separated by semicolons, for example{" "}
                    <code>relaxed; uplifted</code>. Dates are <code>YYYY-MM-DD</code>. COA links start with{" "}
                    <code>https://</code>.
                  </li>
                </ul>
              </div>
            </div>
          )}

          {step === "preview" && preview && counts && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Text weight="plus">{preview.file_name}</Text>
                <Badge color="green" size="small">
                  {included.size} selected to apply
                </Badge>
                {counts.with_errors > 0 && (
                  <Badge color="red" size="small">
                    {counts.with_errors} with errors
                  </Badge>
                )}
                {counts.unmatched > 0 && (
                  <Badge color="orange" size="small">
                    {counts.unmatched} not found
                  </Badge>
                )}
                {counts.with_warnings > 0 && (
                  <Badge color="orange" size="small">
                    {counts.with_warnings} with warnings
                  </Badge>
                )}
                <Badge color="grey" size="small">
                  {counts.no_change} unchanged
                </Badge>
              </div>
              {preview.ignored_columns.length > 0 && (
                <Alert variant="info">
                  These columns were not recognised and are ignored: {preview.ignored_columns.join(", ")}.
                </Alert>
              )}
              <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filter rows">
                {tabs.map((tab) => (
                  <Button
                    key={tab.key}
                    size="small"
                    role="tab"
                    aria-selected={filter === tab.key}
                    variant={filter === tab.key ? "primary" : "secondary"}
                    onClick={() => {
                      setFilter(tab.key)
                      setPage(0)
                    }}
                  >
                    {tab.label} ({tab.count})
                  </Button>
                ))}
              </div>
              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell className="w-10">
                        <Checkbox
                          aria-label="Include all ready rows in this view"
                          checked={allSelected}
                          disabled={selectable.length === 0}
                          onCheckedChange={(on) =>
                            setIncluded((current) => {
                              const next = new Set(current)
                              selectable.forEach((r) => (on ? next.add(r.row) : next.delete(r.row)))
                              return next
                            })
                          }
                        />
                      </Table.HeaderCell>
                      <Table.HeaderCell className="w-24">Row</Table.HeaderCell>
                      <Table.HeaderCell>Product</Table.HeaderCell>
                      <Table.HeaderCell>Changes</Table.HeaderCell>
                      <Table.HeaderCell>Problems and notes</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {pageRows.map((row) => {
                      const badge = STATUS_BADGE[row.status]
                      return (
                        <Table.Row key={row.row} className={row.status === "error" ? "bg-ui-bg-subtle" : undefined}>
                          <Table.Cell>
                            <Checkbox
                              aria-label={`Include row ${row.row}`}
                              checked={included.has(row.row)}
                              disabled={row.status !== "ready"}
                              onCheckedChange={(on) => toggle(row.row, on === true)}
                            />
                          </Table.Cell>
                          <Table.Cell>
                            <div className="flex flex-col gap-y-1">
                              <span className="text-ui-fg-subtle text-xs">{row.row}</span>
                              <Badge size="2xsmall" color={badge.color}>
                                {badge.label}
                              </Badge>
                            </div>
                          </Table.Cell>
                          <Table.Cell className="max-w-[260px]">
                            {row.match ? (
                              <div className="flex flex-col">
                                <Text size="small" weight="plus" className="truncate">
                                  {row.match.title}
                                </Text>
                                <Text size="xsmall" className="text-ui-fg-muted truncate">
                                  {row.match.handle}
                                </Text>
                                <Text size="xsmall" className="text-ui-fg-muted">
                                  matched by {row.match.by === "sku" ? "SKU" : row.match.by.replace("_", " ")}
                                  {!row.match.has_profile ? " (new lab profile)" : ""}
                                </Text>
                              </div>
                            ) : (
                              <Text size="small" className="text-ui-fg-subtle truncate">
                                {row.key.handle || row.key.legacy_id || row.key.sku || "(no identifier)"}
                              </Text>
                            )}
                          </Table.Cell>
                          <Table.Cell className="min-w-[280px]">
                            {row.changes.length === 0 ? (
                              <Text size="small" className="text-ui-fg-muted">
                                {row.status === "no_change" ? "Nothing to change" : "-"}
                              </Text>
                            ) : (
                              row.changes.map((change) => (
                                <ChangeLine
                                  key={change.field}
                                  change={change}
                                  placeholder={row.match?.placeholder_potency ?? false}
                                />
                              ))
                            )}
                          </Table.Cell>
                          <Table.Cell className="min-w-[260px]">
                            {row.errors.map((issue, i) => (
                              <div key={`e${i}`} className="text-ui-fg-error flex gap-x-1 text-xs leading-5">
                                <ExclamationCircle className="mt-0.5 shrink-0" />
                                <span>
                                  {issue.field && issue.field !== "row" ? `${FIELD_LABELS[issue.field as keyof typeof FIELD_LABELS] ?? issue.field}: ` : ""}
                                  {issue.message}
                                </span>
                              </div>
                            ))}
                            {row.warnings.map((issue, i) => (
                              <div key={`w${i}`} className="text-ui-tag-orange-text flex gap-x-1 text-xs leading-5">
                                <span aria-hidden="true">{"⚠"}</span>
                                <span>
                                  <span className="sr-only">Warning: </span>
                                  {issue.message}
                                </span>
                              </div>
                            ))}
                          </Table.Cell>
                        </Table.Row>
                      )
                    })}
                  </Table.Body>
                </Table>
                {pageRows.length === 0 && (
                  <Text className="text-ui-fg-muted py-8 text-center">No rows in this view.</Text>
                )}
              </div>
              <Table.Pagination
                count={visible.length}
                pageSize={PAGE_SIZE}
                pageIndex={page}
                pageCount={pageCount}
                canPreviousPage={page > 0}
                canNextPage={page < pageCount - 1}
                previousPage={() => setPage((p) => Math.max(0, p - 1))}
                nextPage={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              />
            </>
          )}

          {step === "result" && result && (
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-y-4">
              <div className="flex items-center gap-x-2">
                <CheckCircleSolid className="text-ui-tag-green-icon" />
                <Heading level="h2">
                  {result.applied.length} product{result.applied.length === 1 ? "" : "s"} updated
                </Heading>
              </div>
              <Text className="text-ui-fg-subtle">
                {result.applied.filter((a) => a.created_profile).length > 0 &&
                  `${result.applied.filter((a) => a.created_profile).length} got a new lab profile. `}
                {result.skipped.length} row{result.skipped.length === 1 ? " was" : "s were"} not applied. The
                import is saved in the history below the product list, where you can roll it back.
              </Text>
              {result.skipped.length > 0 && (
                <div className="rounded-lg border">
                  <Table>
                    <Table.Header>
                      <Table.Row>
                        <Table.HeaderCell className="w-20">Row</Table.HeaderCell>
                        <Table.HeaderCell>Why it was not applied</Table.HeaderCell>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {result.skipped.slice(0, 50).map((s) => (
                        <Table.Row key={s.row}>
                          <Table.Cell>{s.row}</Table.Cell>
                          <Table.Cell>{s.reason}</Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table>
                </div>
              )}
            </div>
          )}
        </FocusModal.Body>

        <FocusModal.Footer>
          <div className="flex w-full items-center justify-between gap-x-2">
            <div>
              {step === "preview" && (
                <Button variant="secondary" size="small" onClick={reset}>
                  Choose another file
                </Button>
              )}
            </div>
            <div className="flex items-center gap-x-2">
              {step === "result" ? (
                <>
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={confirmRollback}
                    isLoading={rollbackMutation.isPending}
                  >
                    <ArrowUturnLeft /> Roll back this import
                  </Button>
                  <Button size="small" onClick={() => close(false)}>
                    Done
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="secondary" size="small" onClick={() => close(false)}>
                    Cancel
                  </Button>
                  {step === "preview" && (
                    <Button
                      size="small"
                      disabled={included.size === 0}
                      isLoading={applyMutation.isPending}
                      onClick={confirmApply}
                    >
                      Apply {included.size} row{included.size === 1 ? "" : "s"}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>
  )
}
