import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminProduct, DetailWidgetProps } from "@medusajs/framework/types"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Button, Container, FocusModal, Heading, Text, toast } from "@medusajs/ui"
import { useState } from "react"
import {
  checkLocalPhoto,
  generateListing,
  getListingStatus,
  getProductState,
  markWarningsReviewed,
  uploadAndPrepare,
  type Generation,
  type Review,
} from "../components/listing/api"
import { PublishChecklist } from "../components/listing/checklist"
import { ExistingReview } from "../components/listing/existing-review"
import { AI_DISABLED_TEXT, PhotoDropzone, ProgressStatus, useProgressMessage, WarningsList } from "../components/listing/parts"

type Phase =
  | { kind: "choose" }
  | { kind: "uploading" }
  | { kind: "reading" }
  | { kind: "review"; generation: Generation; review: Review }
  | { kind: "failed"; message: string }

// Product page: for drafts the listing assistant created, the checklist of
// what to do before publishing; for any product, "Generate listing from
// photos" (description, subtitle, alt text, attribute fills) with a review
// where only ticked items are saved.
const ProductListingAssistantWidget = ({ data: product }: DetailWidgetProps<AdminProduct>) => {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState<Phase>({ kind: "choose" })
  const [problems, setProblems] = useState<string[]>([])
  const message = useProgressMessage(phase.kind === "reading")
  const { data: status } = useQuery({ queryKey: ["listing-assistant", "status"], queryFn: getListingStatus, staleTime: 30_000 })
  const { data: state } = useQuery({
    queryKey: ["listing-assistant", "product", product.id],
    queryFn: () => getProductState(product.id),
  })
  const reviewed = useMutation({
    mutationFn: (id: string) => markWarningsReviewed(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["listing-assistant", "product", product.id] })
      toast.success("Warnings marked as reviewed")
    },
  })
  const max = status?.limits.max_photos_per_product ?? 8

  const start = async (files: File[]) => {
    const local = files.map((f) => checkLocalPhoto(f, status?.limits.max_photo_bytes ?? 10 * 1024 * 1024)).filter((m): m is string => Boolean(m))
    if (files.length > max) local.push(`Use at most ${max} photos.`)
    if (local.length) {
      setProblems(local)
      return
    }
    setProblems([])
    setPhase({ kind: "uploading" })
    try {
      const { photos, problems: bad } = await uploadAndPrepare(files)
      setProblems(bad)
      if (!photos.length) {
        setPhase({ kind: "choose" })
        return
      }
      setPhase({ kind: "reading" })
      const result = await generateListing({
        photos: photos.map((p) => ({ file_id: p.photo_id, file_name: p.file_name })),
        product_id: product.id,
      })
      if (!result.ok || !result.review) {
        setPhase({ kind: "failed", message: result.ok ? "No draft could be built." : result.message })
      } else {
        setPhase({ kind: "review", generation: result.generation, review: result.review })
      }
    } catch (e) {
      setPhase({ kind: "failed", message: e instanceof Error ? e.message : "Something went wrong." })
    }
  }

  const close = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setPhase({ kind: "choose" })
      setProblems([])
    }
  }

  const checklist = state?.checklist
  const created = state?.generation?.applied?.action === "created_draft"
  const warnings = (state?.warnings ?? []).filter((w) => w.severity === "warning")

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between gap-x-4 px-6 py-4">
        <div className="flex flex-col">
          <Heading level="h2">Listing assistant</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            {created ? "Created from photos. Nothing is published until you do it." : "Draft the description, subtitle and alt text from product photos."}
          </Text>
        </div>
        <Button size="small" variant="secondary" disabled={!status?.enabled} onClick={() => setOpen(true)}>
          Generate listing from photos
        </Button>
      </div>
      {status && !status.enabled && (
        <div className="px-6 py-3">
          <Text size="small" className="text-ui-fg-subtle">
            {AI_DISABLED_TEXT}.
          </Text>
        </div>
      )}
      {checklist && (
        <div className="flex flex-col gap-y-3 px-6 py-4">
          <Text weight="plus">Before publishing</Text>
          <PublishChecklist
            items={checklist}
            reviewing={reviewed.isPending}
            onReviewWarnings={state?.generation ? () => reviewed.mutate(state.generation!.id) : undefined}
          />
          {warnings.length > 0 && (
            <details>
              <summary className="cursor-pointer">
                <Text size="small" as="span">
                  Photo compliance warnings ({warnings.length})
                </Text>
              </summary>
              <div className="pt-2">
                <WarningsList warnings={state?.warnings ?? []} />
              </div>
            </details>
          )}
        </div>
      )}

      <FocusModal open={open} onOpenChange={close}>
        <FocusModal.Content>
          <FocusModal.Header>
            <Heading level="h2">Generate listing from photos: {product.title}</Heading>
          </FocusModal.Header>
          <FocusModal.Body className="overflow-y-auto">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-y-4 px-6 py-6">
              {problems.length > 0 && (
                <Alert variant="error">
                  <ul>
                    {problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </Alert>
              )}
              {phase.kind === "choose" && (
                <PhotoDropzone
                  title="Drop photos of this product"
                  hint={`1 to ${max} photos of the packaging (front, back, sides). JPEG, PNG, WEBP or HEIC, up to 10 MB each.`}
                  onFiles={start}
                />
              )}
              {phase.kind === "uploading" && <ProgressStatus message="Uploading and preparing the photos." />}
              {phase.kind === "reading" && <ProgressStatus message={message} />}
              {phase.kind === "failed" && (
                <div className="flex flex-col items-start gap-y-3">
                  <Alert variant="error">{phase.message}</Alert>
                  <Button variant="secondary" onClick={() => setPhase({ kind: "choose" })}>
                    Try again
                  </Button>
                </div>
              )}
              {phase.kind === "review" && (
                <ExistingReview
                  productId={product.id}
                  generation={phase.generation}
                  review={phase.review}
                  onApplied={() => {
                    queryClient.invalidateQueries({ queryKey: ["listing-assistant", "product", product.id] })
                    close(false)
                    // The core product page caches the product; reload to show the new copy.
                    window.setTimeout(() => window.location.reload(), 300)
                  }}
                />
              )}
            </div>
          </FocusModal.Body>
        </FocusModal.Content>
      </FocusModal>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "product.details.after",
})

export default ProductListingAssistantWidget
