import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Badge, Button, FocusModal, Input, Table, Text, toast } from "@medusajs/ui"
import { useEffect, useRef, useState } from "react"
import { getVocabulary, LabApiError, listProducts } from "../../lib/lab-api"
import type { Issue, LabFieldName, LabValue } from "../../lib/lab-types"
import {
  applyCoa,
  checkLocalFile,
  getCoaPreview,
  readCoa,
  uploadCoaFile,
  type CoaExtraction,
  type CoaPreview,
  type MatchSuggestion,
} from "./coa-api"
import { CoaDropzone } from "./coa-dropzone"
import { COA_DISABLED_TEXT, ReadingStatus, useCoaStatus } from "./coa-reader-modal"
import { CoaReview } from "./coa-review"

// Bulk mode: drop many certificates, each is read in turn (two at a time),
// matched to a SUGGESTED product by batch id or name, and waits in a queue.
// Staff pick (confirm) the product, review, and save each one.

type ItemState = "waiting" | "uploading" | "reading" | "ready" | "failed" | "saved"

type Item = {
  key: string
  file: File
  state: ItemState
  message?: string
  extraction?: CoaExtraction
  suggestions?: MatchSuggestion[]
  product?: { id: string; title: string }
  preview?: CoaPreview
}

const PARALLEL = 2

const STATE_LABEL: Record<ItemState, { text: string; color: "grey" | "blue" | "green" | "red" | "orange" }> = {
  waiting: { text: "Waiting", color: "grey" },
  uploading: { text: "Uploading", color: "blue" },
  reading: { text: "Reading", color: "blue" },
  ready: { text: "Needs review", color: "orange" },
  failed: { text: "Not read", color: "red" },
  saved: { text: "Saved", color: "green" },
}

const ProductPicker = ({
  suggestions,
  chosen,
  onChoose,
}: {
  suggestions: MatchSuggestion[]
  chosen: string | null
  onChoose: (product: { id: string; title: string }) => void
}) => {
  const [q, setQ] = useState("")
  const [query, setQuery] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setQuery(q.trim()), 300)
    return () => clearTimeout(timer)
  }, [q])
  const { data, isFetching } = useQuery({
    queryKey: ["lab-data", "coa-product-search", query],
    queryFn: () => listProducts({ q: query, offset: 0, limit: 8 }),
    enabled: query.length >= 2,
  })
  return (
    <div className="flex flex-col gap-y-2">
      <Text size="small" weight="plus">
        Which product is this certificate for?
      </Text>
      {suggestions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {suggestions.map((s) => (
            <Button
              key={s.product_id}
              size="small"
              variant={chosen === s.product_id ? "primary" : "secondary"}
              aria-pressed={chosen === s.product_id}
              title={s.reason}
              onClick={() => onChoose({ id: s.product_id, title: s.title })}
            >
              {s.title}
              <span className="text-ui-fg-muted ml-1 text-xs">
                {s.by === "batch_id" ? "batch match" : `${Math.round(s.score * 100)}% name`}
              </span>
            </Button>
          ))}
        </div>
      ) : (
        <Text size="small" className="text-ui-fg-subtle">
          No likely product found. Search for it below.
        </Text>
      )}
      <Text size="xsmall" className="text-ui-fg-subtle">
        Suggestions are only a guess: pick the product to confirm it.
      </Text>
      <Input
        size="small"
        type="search"
        placeholder="Search another product by name"
        aria-label="Search products"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {query.length >= 2 && (
        <div className="flex flex-wrap gap-2">
          {isFetching && <Text size="xsmall">Searching...</Text>}
          {data?.products.map((p) => (
            <Button
              key={p.product_id}
              size="small"
              variant={chosen === p.product_id ? "primary" : "transparent"}
              onClick={() => onChoose({ id: p.product_id, title: p.title })}
            >
              {p.title}
            </Button>
          ))}
          {data && data.products.length === 0 && <Text size="xsmall">No products match.</Text>}
        </div>
      )}
    </div>
  )
}

type Props = { open: boolean; onOpenChange: (open: boolean) => void }

export const CoaBulkModal = ({ open, onOpenChange }: Props) => {
  const queryClient = useQueryClient()
  const { data: status } = useCoaStatus(open)
  const { data: vocab } = useQuery({
    queryKey: ["lab-data", "vocabulary"],
    queryFn: getVocabulary,
    staleTime: Infinity,
    enabled: open,
  })
  const [items, setItems] = useState<Item[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [issues, setIssues] = useState<Issue[]>([])
  const [loadingPreview, setLoadingPreview] = useState(false)
  const running = useRef(0)
  const started = useRef(new Set<string>())
  const counter = useRef(0)

  const patch = (key: string, next: Partial<Item>) =>
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...next } : item)))

  const readOne = async (item: Item) => {
    try {
      patch(item.key, { state: "uploading" })
      const uploaded = await uploadCoaFile(item.file)
      patch(item.key, { state: "reading" })
      const result = await readCoa({ file_id: uploaded.id, file_name: item.file.name })
      if ("failed" in result) {
        patch(item.key, { state: "failed", message: result.message, extraction: result.extraction ?? undefined })
      } else {
        patch(item.key, { state: "ready", extraction: result.extraction, suggestions: result.suggestions })
      }
    } catch (error) {
      patch(item.key, { state: "failed", message: error instanceof LabApiError ? error.message : "Could not read this file." })
    }
    queryClient.invalidateQueries({ queryKey: ["lab-data", "coa-status"] })
  }

  // Simple queue: start waiting items while fewer than PARALLEL run.
  useEffect(() => {
    const waiting = items.filter((i) => i.state === "waiting" && !started.current.has(i.key))
    for (const item of waiting) {
      if (running.current >= PARALLEL) {
        break
      }
      started.current.add(item.key)
      running.current += 1
      patch(item.key, { state: "uploading" })
      readOne(item).finally(() => {
        running.current -= 1
        setItems((list) => [...list])
      })
    }
  }, [items])

  const addFiles = (files: File[]) => {
    const next: Item[] = files.map((file) => {
      const problem = checkLocalFile(file, status)
      counter.current += 1
      return {
        key: `${counter.current}-${file.name}`,
        file,
        state: problem ? "failed" : "waiting",
        message: problem ?? undefined,
      }
    })
    setItems((list) => [...list, ...next])
  }

  const activeItem = items.find((i) => i.key === active) ?? null

  const choose = async (item: Item, product: { id: string; title: string }) => {
    if (!item.extraction) return
    setIssues([])
    setLoadingPreview(true)
    try {
      const result = await getCoaPreview(item.extraction.id, product.id)
      patch(item.key, { product, preview: result.preview ?? undefined, extraction: result.extraction })
    } catch (error) {
      toast.error(error instanceof LabApiError ? error.message : "Could not load the preview.")
    } finally {
      setLoadingPreview(false)
    }
  }

  const apply = useMutation({
    mutationFn: (input: { item: Item; values: Partial<Record<LabFieldName, LabValue>>; ack: boolean }) =>
      applyCoa(input.item.extraction!.id, {
        product_id: input.item.product!.id,
        values: input.values,
        acknowledge_critical: input.ack,
      }),
    onSuccess: (_result, input) => {
      queryClient.invalidateQueries({ queryKey: ["lab-data"] })
      patch(input.item.key, { state: "saved" })
      toast.success(`Saved lab data for ${input.item.product?.title}`)
      const next = items.find((i) => i.state === "ready" && i.key !== input.item.key)
      setActive(next?.key ?? null)
    },
    onError: (error) => {
      if (error instanceof LabApiError) {
        setIssues(error.issues)
        toast.error(error.issues.length ? "Some values need fixing." : error.message)
      } else {
        toast.error("Something went wrong. Try again.")
      }
    },
  })

  // Off until the server says the reader is configured.
  const disabled = !status?.enabled
  const off = status ? !status.enabled : false
  const busy = items.some((i) => ["waiting", "uploading", "reading"].includes(i.state))

  return (
    <FocusModal
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setItems([])
          setActive(null)
        }
        onOpenChange(next)
      }}
    >
      <FocusModal.Content>
        <FocusModal.Header>
          <FocusModal.Title>Read lab certificates</FocusModal.Title>
          <FocusModal.Description className="sr-only">
            Upload several certificates, confirm the product for each, review and save.
          </FocusModal.Description>
        </FocusModal.Header>
        <FocusModal.Body className="flex flex-col gap-y-4 overflow-y-auto p-6">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-y-4">
            {off && <Alert variant="info">{COA_DISABLED_TEXT}. Bulk CSV upload and manual entry keep working.</Alert>}
            <CoaDropzone
              multiple
              disabled={disabled}
              title={off ? COA_DISABLED_TEXT : "Drag lab certificates (COAs) here"}
              hint="Several PDFs or photos at once. Each is read, matched to a likely product, and waits for your review."
              onFiles={addFiles}
            />
            {status?.enabled && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                ${status.budget.remaining_usd.toFixed(2)} of this month&apos;s ${status.budget.limit_usd.toFixed(2)} AI budget left.
                Up to {status.limits.per_hour} certificates per hour per person.
              </Text>
            )}

            {items.length > 0 && (
              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>File</Table.HeaderCell>
                      <Table.HeaderCell>On the certificate</Table.HeaderCell>
                      <Table.HeaderCell>Status</Table.HeaderCell>
                      <Table.HeaderCell>Product</Table.HeaderCell>
                      <Table.HeaderCell />
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {items.map((item) => {
                      const reading = item.extraction?.extraction
                      const label = STATE_LABEL[item.state]
                      return (
                        <Table.Row key={item.key} className={item.key === active ? "bg-ui-bg-highlight" : ""}>
                          <Table.Cell className="max-w-[220px] truncate" title={item.file.name}>
                            {item.file.name}
                          </Table.Cell>
                          <Table.Cell>
                            <Text size="small">{reading?.sample_name?.value ?? "-"}</Text>
                            {reading?.batch_id?.value && (
                              <Text size="xsmall" className="text-ui-fg-subtle">
                                Batch {reading.batch_id.value}
                              </Text>
                            )}
                          </Table.Cell>
                          <Table.Cell>
                            <Badge size="2xsmall" color={label.color}>
                              {label.text}
                            </Badge>
                            {item.message && (
                              <Text size="xsmall" className="text-ui-fg-error">
                                {item.message}
                              </Text>
                            )}
                          </Table.Cell>
                          <Table.Cell>
                            {item.product?.title ?? (item.suggestions?.[0] ? (
                              <Text size="xsmall" className="text-ui-fg-subtle">
                                Suggested: {item.suggestions[0].title}
                              </Text>
                            ) : (
                              "-"
                            ))}
                          </Table.Cell>
                          <Table.Cell className="text-right">
                            {item.state === "ready" && (
                              <Button size="small" variant="secondary" onClick={() => setActive(item.key)}>
                                Review
                              </Button>
                            )}
                          </Table.Cell>
                        </Table.Row>
                      )
                    })}
                  </Table.Body>
                </Table>
              </div>
            )}
            {busy && !activeItem && <ReadingStatus message="Reading certificates. You can review finished ones while the rest are read." />}

            {activeItem && activeItem.extraction && (
              <div className="flex flex-col gap-y-4 rounded-lg border p-4">
                <Text weight="plus">{activeItem.file.name}</Text>
                <ProductPicker
                  suggestions={activeItem.suggestions ?? []}
                  chosen={activeItem.product?.id ?? null}
                  onChoose={(product) => choose(activeItem, product)}
                />
                {loadingPreview && <Text size="small">Loading the comparison...</Text>}
                {activeItem.product && activeItem.preview && !loadingPreview && (
                  <CoaReview
                    extraction={activeItem.extraction}
                    preview={activeItem.preview}
                    productTitle={activeItem.product.title}
                    terpeneSuggestions={vocab?.terpenes ?? []}
                    applying={apply.isPending}
                    issues={issues}
                    onCancel={() => setActive(null)}
                    onApply={(values, ack) => {
                      setIssues([])
                      apply.mutate({ item: activeItem, values, ack })
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </FocusModal.Body>
        <FocusModal.Footer>
          <Button variant="secondary" size="small" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>
  )
}
