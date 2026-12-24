import { Spinner } from "@medusajs/icons"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Button, FocusModal, Text, toast } from "@medusajs/ui"
import { useEffect, useState } from "react"
import { getVocabulary, LabApiError } from "../../lib/lab-api"
import type { Issue, LabFieldName, LabProduct, LabValue } from "../../lib/lab-types"
import {
  applyCoa,
  checkLocalFile,
  getCoaStatus,
  readCoa,
  uploadCoaFile,
  type CoaExtraction,
  type CoaPreview,
} from "./coa-api"
import { CoaDropzone } from "./coa-dropzone"
import { CoaReview } from "./coa-review"

export const COA_DISABLED_TEXT = "Set ANTHROPIC_API_KEY to enable"

export function useCoaStatus(enabled = true) {
  return useQuery({
    queryKey: ["lab-data", "coa-status"],
    queryFn: getCoaStatus,
    staleTime: 60_000,
    enabled,
  })
}

const READING_MESSAGES = [
  "Reading the certificate. This usually takes under a minute.",
  "Looking for potency, terpenes and safety results.",
  "Checking every value against the lab-data rules.",
]

// Rotating, screen-reader friendly status text while a read is running.
export function useReadingMessage(active: boolean): string {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    if (!active) {
      setIndex(0)
      return
    }
    const timer = setInterval(() => setIndex((i) => Math.min(i + 1, READING_MESSAGES.length - 1)), 12_000)
    return () => clearInterval(timer)
  }, [active])
  return READING_MESSAGES[index]
}

export const ReadingStatus = ({ message }: { message: string }) => (
  <div className="flex flex-col items-center gap-y-3 py-12" role="status" aria-live="polite">
    <Spinner className="text-ui-fg-interactive animate-spin" />
    <Text>{message}</Text>
    <Text size="small" className="text-ui-fg-subtle">
      Nothing is saved until you review the values.
    </Text>
  </div>
)

type Phase =
  | { kind: "choose" }
  | { kind: "uploading" }
  | { kind: "reading" }
  | { kind: "review"; extraction: CoaExtraction; preview: CoaPreview }
  | { kind: "failed"; message: string }

type Props = {
  product: LabProduct
  open: boolean
  onOpenChange: (open: boolean) => void
  onApplied?: (product: LabProduct) => void
}

// "Read lab certificate" for one product: drop a COA, wait for the reading,
// review side by side, save the ticked values (data_source coa_ai).
export const CoaReaderModal = ({ product, open, onOpenChange, onApplied }: Props) => {
  const queryClient = useQueryClient()
  const { data: status } = useCoaStatus(open)
  const { data: vocab } = useQuery({
    queryKey: ["lab-data", "vocabulary"],
    queryFn: getVocabulary,
    staleTime: Infinity,
    enabled: open,
  })
  const [phase, setPhase] = useState<Phase>({ kind: "choose" })
  const [issues, setIssues] = useState<Issue[]>([])
  const message = useReadingMessage(phase.kind === "reading")

  useEffect(() => {
    if (open) {
      setPhase({ kind: "choose" })
      setIssues([])
    }
  }, [open])

  const start = async (file: File) => {
    const problem = checkLocalFile(file, status)
    if (problem) {
      setPhase({ kind: "failed", message: problem })
      return
    }
    try {
      setPhase({ kind: "uploading" })
      const uploaded = await uploadCoaFile(file)
      setPhase({ kind: "reading" })
      const result = await readCoa({ file_id: uploaded.id, file_name: file.name, product_id: product.product_id })
      queryClient.invalidateQueries({ queryKey: ["lab-data", "coa-status"] })
      if ("failed" in result) {
        setPhase({ kind: "failed", message: result.message })
      } else if (!result.preview) {
        setPhase({ kind: "failed", message: "The reading has no usable result. Enter the values by hand." })
      } else {
        setPhase({ kind: "review", extraction: result.extraction, preview: result.preview })
      }
    } catch (error) {
      setPhase({
        kind: "failed",
        message: error instanceof LabApiError ? error.message : "Something went wrong. Try again.",
      })
    }
  }

  const apply = useMutation({
    mutationFn: (input: { id: string; values: Partial<Record<LabFieldName, LabValue>>; ack: boolean }) =>
      applyCoa(input.id, { product_id: product.product_id, values: input.values, acknowledge_critical: input.ack }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["lab-data"] })
      toast.success("Lab data saved from the certificate", {
        description: result.warnings.length ? result.warnings.map((w) => w.message).join(" ") : undefined,
      })
      onApplied?.(result.product)
      onOpenChange(false)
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

  return (
    <FocusModal open={open} onOpenChange={onOpenChange}>
      <FocusModal.Content>
        <FocusModal.Header>
          <FocusModal.Title>Read lab certificate: {product.title}</FocusModal.Title>
          <FocusModal.Description className="sr-only">
            Upload a certificate of analysis, review what was read, and save the values you confirm.
          </FocusModal.Description>
        </FocusModal.Header>
        <FocusModal.Body className="flex flex-col gap-y-4 overflow-y-auto p-6">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-y-4">
            {off && (
              <Alert variant="info">
                {COA_DISABLED_TEXT}. Manual entry keeps working: close this and use the lab-data form.
              </Alert>
            )}
            {(phase.kind === "choose" || phase.kind === "failed") && (
              <>
                {phase.kind === "failed" && <Alert variant="error">{phase.message}</Alert>}
                <CoaDropzone
                  disabled={disabled}
                  title={off ? COA_DISABLED_TEXT : "Drag the lab certificate (COA) here"}
                  hint="PDF up to 20 MB, or a photo up to 5 MB. Only the file is sent to the reader."
                  onFiles={(files) => start(files[0])}
                />
                <Text size="small" className="text-ui-fg-subtle">
                  The reader copies what is printed and leaves anything unclear empty. You check every value
                  before it is saved{status?.enabled ? `; $${status.budget.remaining_usd.toFixed(2)} of this month's AI budget is left` : ""}.
                </Text>
              </>
            )}
            {phase.kind === "uploading" && <ReadingStatus message="Uploading the certificate." />}
            {phase.kind === "reading" && <ReadingStatus message={message} />}
            {phase.kind === "review" && (
              <CoaReview
                extraction={phase.extraction}
                preview={phase.preview}
                productTitle={product.title}
                terpeneSuggestions={vocab?.terpenes ?? []}
                applying={apply.isPending}
                issues={issues}
                onCancel={() => onOpenChange(false)}
                onApply={(values, ack) => {
                  setIssues([])
                  apply.mutate({ id: phase.extraction.id, values, ack })
                }}
              />
            )}
          </div>
        </FocusModal.Body>
        {phase.kind !== "review" && (
          <FocusModal.Footer>
            <Button variant="secondary" size="small" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </FocusModal.Footer>
        )}
      </FocusModal.Content>
    </FocusModal>
  )
}
