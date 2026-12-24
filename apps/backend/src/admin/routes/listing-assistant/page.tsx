import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Sparkles } from "@medusajs/icons"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Badge, Button, Container, Heading, Tabs, Text } from "@medusajs/ui"
import { useCallback, useState } from "react"
import {
  checkLocalPhoto,
  discardGeneration,
  generateListing,
  getGeneration,
  getListingStatus,
  groupPhotos,
  listGenerations,
  ListingApiError,
  newBatchId,
  uploadAndPrepare,
  type GoodPhoto,
  type Generation,
  type ListingStatus,
  type Review,
} from "../../components/listing/api"
import { DraftEditor } from "../../components/listing/draft-editor"
import { ExistingReview } from "../../components/listing/existing-review"
import { GroupBoard, type BoardGroup } from "../../components/listing/group-board"
import { DisabledNotice, PhotoDropzone, ProgressStatus, useProgressMessage } from "../../components/listing/parts"

function useListingStatus() {
  return useQuery({ queryKey: ["listing-assistant", "status"], queryFn: getListingStatus, staleTime: 30_000 })
}

function errorText(e: unknown): string {
  return e instanceof ListingApiError || e instanceof Error ? e.message : "Something went wrong. Try again."
}

const CreatedNotice = ({ productId, onAnother }: { productId: string; onAnother: () => void }) => (
  <div className="flex flex-col items-start gap-y-3 py-6">
    <Alert variant="success">
      Draft product created. It is unpublished, has no prices and no stock. Open it to set prices per size, enter stock,
      add lab data from the certificate and review the warnings; then publish it yourself.
    </Alert>
    <div className="flex gap-2">
      <Button asChild>
        <a href={`/app/products/${productId}`}>Open the draft product</a>
      </Button>
      <Button variant="secondary" onClick={onAnother}>
        List another product
      </Button>
    </div>
  </div>
)

type SinglePhase =
  | { kind: "choose" }
  | { kind: "uploading" }
  | { kind: "reading" }
  | { kind: "review"; generation: Generation; review: Review }
  | { kind: "existing"; productId: string; generation: Generation; review: Review }
  | { kind: "created"; productId: string }
  | { kind: "updated"; productId: string }
  | { kind: "failed"; message: string }

// One product: drop 1-8 photos, wait, review, create as draft.
const SingleProduct = ({ status }: { status: ListingStatus | undefined }) => {
  const [phase, setPhase] = useState<SinglePhase>({ kind: "choose" })
  const [problems, setProblems] = useState<string[]>([])
  const message = useProgressMessage(phase.kind === "reading")
  const enabled = Boolean(status?.enabled)
  const max = status?.limits.max_photos_per_product ?? 8

  const start = async (files: File[]) => {
    const local = files.map((f) => checkLocalPhoto(f, status?.limits.max_photo_bytes ?? 10 * 1024 * 1024)).filter((m): m is string => Boolean(m))
    if (local.length) {
      setProblems(local)
      return
    }
    if (files.length > max) {
      setProblems([`Use at most ${max} photos of one product. For many products, use "Many products".`])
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
      const result = await generateListing({ photos: photos.map((p) => ({ file_id: p.photo_id, file_name: p.file_name })) })
      if (!result.ok) {
        setPhase({ kind: "failed", message: result.message })
      } else if (!result.review) {
        setPhase({ kind: "failed", message: "The reading could not be turned into a draft. Try again." })
      } else {
        setPhase({ kind: "review", generation: result.generation, review: result.review })
      }
    } catch (e) {
      setPhase({ kind: "failed", message: errorText(e) })
    }
  }

  const switchToExisting = async (generation: Generation, productId: string) => {
    try {
      const fresh = await getGeneration(generation.id, productId)
      if (fresh.review) setPhase({ kind: "existing", productId, generation: fresh.generation, review: fresh.review })
    } catch (e) {
      setPhase({ kind: "failed", message: errorText(e) })
    }
  }

  const reset = () => {
    setProblems([])
    setPhase({ kind: "choose" })
  }

  return (
    <div className="flex flex-col gap-y-4">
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
          disabled={!enabled}
          title="Drop photos of one product"
          hint={`1 to ${max} photos (front, back, sides), JPEG, PNG, WEBP or HEIC, up to 10 MB each. Never photos of people.`}
          onFiles={start}
        />
      )}
      {phase.kind === "uploading" && <ProgressStatus message="Uploading and preparing the photos." detail="Photos are resized and their location data removed." />}
      {phase.kind === "reading" && <ProgressStatus message={message} />}
      {phase.kind === "failed" && (
        <div className="flex flex-col items-start gap-y-3">
          <Alert variant="error">{phase.message}</Alert>
          <Button variant="secondary" onClick={reset}>
            Try again
          </Button>
        </div>
      )}
      {phase.kind === "review" && (
        <>
          <div className="flex justify-end">
            <Button size="small" variant="secondary" onClick={reset}>
              Start over
            </Button>
          </div>
          <DraftEditor
            generation={phase.generation}
            review={phase.review}
            onCreated={(productId) => setPhase({ kind: "created", productId })}
            onUpdateExisting={(productId) => switchToExisting(phase.generation, productId)}
          />
        </>
      )}
      {phase.kind === "existing" && (
        <>
          <Alert variant="info">
            Updating the existing product "{phase.review.existing?.title}" with what was read from the photos. Only ticked items are saved.
          </Alert>
          <ExistingReview
            productId={phase.productId}
            generation={phase.generation}
            review={phase.review}
            onApplied={() => setPhase({ kind: "updated", productId: phase.productId })}
          />
        </>
      )}
      {phase.kind === "created" && <CreatedNotice productId={phase.productId} onAnother={reset} />}
      {phase.kind === "updated" && (
        <div className="flex gap-2">
          <Button asChild>
            <a href={`/app/products/${phase.productId}`}>Open the product</a>
          </Button>
          <Button variant="secondary" onClick={reset}>
            List another product
          </Button>
        </div>
      )}
    </div>
  )
}

type QueueItem = {
  group: BoardGroup
  status: "queued" | "generating" | "ready" | "failed" | "created" | "updated" | "discarded"
  generation?: Generation
  review?: Review
  message?: string
  product_id?: string
  open?: boolean
  existing?: { productId: string; review: Review }
}

const STATUS_BADGE: Record<QueueItem["status"], { color: "grey" | "blue" | "green" | "red" | "orange"; text: string }> = {
  queued: { color: "grey", text: "Waiting" },
  generating: { color: "blue", text: "Reading" },
  ready: { color: "orange", text: "Ready to review" },
  failed: { color: "red", text: "Failed" },
  created: { color: "green", text: "Draft created" },
  updated: { color: "green", text: "Existing updated" },
  discarded: { color: "grey", text: "Discarded" },
}

// Many products: drop all photos, check the grouping, generate a draft per
// group, then approve, edit or discard each one in the queue.
const ManyProducts = ({ status }: { status: ListingStatus | undefined }) => {
  const enabled = Boolean(status?.enabled)
  const maxBatch = status?.limits.max_photos_per_batch ?? 80
  const maxPer = status?.limits.max_photos_per_product ?? 8
  const [batchId, setBatchId] = useState(newBatchId)
  const [stage, setStage] = useState<"choose" | "preparing" | "grouping" | "queue">("choose")
  const [photos, setPhotos] = useState<GoodPhoto[]>([])
  const [groups, setGroups] = useState<BoardGroup[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [queue, setQueue] = useState<QueueItem[]>([])

  const update = useCallback((key: string, patch: Partial<QueueItem>) => {
    setQueue((all) => all.map((q) => (q.group.key === key ? { ...q, ...patch } : q)))
  }, [])

  const start = async (files: File[]) => {
    const local = files.map((f) => checkLocalPhoto(f, status?.limits.max_photo_bytes ?? 10 * 1024 * 1024)).filter((m): m is string => Boolean(m))
    if (files.length > maxBatch) local.push(`At most ${maxBatch} photos per upload.`)
    if (local.length) {
      setProblems(local)
      return
    }
    setProblems([])
    setStage("preparing")
    try {
      const { photos: good, problems: bad } = await uploadAndPrepare(files)
      setProblems(bad)
      setPhotos(good)
      if (!good.length) {
        setStage("choose")
        return
      }
      const grouped = await groupPhotos({
        photos: good.map((p) => ({ file_id: p.photo_id, file_name: p.file_name })),
        batch_id: batchId,
        use_ai: true,
      })
      setNotice(grouped.message)
      setGroups(grouped.groups)
      setStage("grouping")
    } catch (e) {
      setProblems([errorText(e)])
      setStage("choose")
    }
  }

  const runOne = async (item: QueueItem) => {
    update(item.group.key, { status: "generating", message: undefined })
    const byId = new Map(photos.map((p) => [p.photo_id, p]))
    try {
      const result = await generateListing({
        photos: item.group.photo_ids.map((id) => ({ file_id: id, file_name: byId.get(id)?.file_name ?? id })),
        batch_id: batchId,
      })
      if (!result.ok || !result.review) {
        update(item.group.key, { status: "failed", message: result.ok ? "No draft could be built." : result.message, generation: result.generation ?? undefined })
      } else {
        update(item.group.key, { status: "ready", generation: result.generation, review: result.review })
      }
    } catch (e) {
      update(item.group.key, { status: "failed", message: errorText(e) })
    }
  }

  const generateAll = async () => {
    const items: QueueItem[] = groups.filter((g) => g.photo_ids.length).map((group) => ({ group, status: "queued" }))
    setQueue(items)
    setStage("queue")
    // Two at a time keeps under the per-admin limit of calls in flight.
    let next = 0
    const worker = async () => {
      while (next < items.length) {
        const item = items[next++]
        await runOne(item)
      }
    }
    await Promise.all([worker(), worker()])
  }

  const reset = () => {
    setBatchId(newBatchId())
    setStage("choose")
    setPhotos([])
    setGroups([])
    setQueue([])
    setNotice(null)
    setProblems([])
  }

  const tooBig = groups.some((g) => g.photo_ids.length > maxPer)
  const done = queue.filter((q) => ["created", "updated", "discarded"].includes(q.status)).length

  return (
    <div className="flex flex-col gap-y-4">
      {problems.length > 0 && (
        <Alert variant="error">
          <ul>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
      )}
      {stage === "choose" && (
        <PhotoDropzone
          disabled={!enabled}
          title="Drop photos of many products"
          hint={`Up to ${maxBatch} photos. Name files by product (moon-melon-front.jpg, moon-melon-back.jpg) to help the grouping.`}
          onFiles={start}
        />
      )}
      {stage === "preparing" && <ProgressStatus message="Uploading, preparing and sorting the photos into products." />}
      {stage === "grouping" && (
        <>
          {notice && <Alert variant="info">{notice}</Alert>}
          <Text size="small" className="text-ui-fg-subtle">
            Check the groups: one group per product. Drag photos between groups or use "Move to".
          </Text>
          <GroupBoard photos={photos} groups={groups} maxPerProduct={maxPer} onChange={setGroups} />
          <div className="flex gap-2">
            <Button onClick={generateAll} disabled={tooBig || !groups.some((g) => g.photo_ids.length)}>
              Generate {groups.filter((g) => g.photo_ids.length).length} drafts
            </Button>
            <Button variant="secondary" onClick={reset}>
              Start over
            </Button>
          </div>
        </>
      )}
      {stage === "queue" && (
        <>
          <div className="flex items-center justify-between">
            <Text size="small" className="text-ui-fg-subtle">
              {done} of {queue.length} handled
            </Text>
            <Button size="small" variant="secondary" onClick={reset}>
              New upload
            </Button>
          </div>
          <ul className="flex flex-col gap-y-3">
            {queue.map((item) => {
              const badge = STATUS_BADGE[item.status]
              const first = photos.find((p) => p.photo_id === item.group.photo_ids[0])
              return (
                <li key={item.group.key} className="rounded-lg border">
                  <div className="flex items-center gap-x-3 px-4 py-3">
                    {first?.url ? <img src={first.url} alt="" className="bg-ui-bg-subtle h-12 w-12 rounded object-contain" /> : null}
                    <div className="flex min-w-0 flex-1 flex-col">
                      <Text size="small" weight="plus" className="truncate">
                        {item.review?.proposal.title ?? item.group.label}
                      </Text>
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {item.group.photo_ids.length} photo{item.group.photo_ids.length === 1 ? "" : "s"}
                        {item.review?.duplicates.length ? " · may already exist" : ""}
                        {item.review?.warnings.some((w) => w.severity === "warning") ? " · has warnings" : ""}
                        {item.message ? ` · ${item.message}` : ""}
                      </Text>
                    </div>
                    <Badge size="2xsmall" color={badge.color}>
                      {badge.text}
                    </Badge>
                    {item.status === "ready" && (
                      <Button size="small" variant="secondary" onClick={() => update(item.group.key, { open: !item.open })}>
                        {item.open ? "Close" : "Review"}
                      </Button>
                    )}
                    {item.status === "failed" && (
                      <Button size="small" variant="secondary" onClick={() => runOne(item)}>
                        Retry
                      </Button>
                    )}
                    {(item.status === "created" || item.status === "updated") && item.product_id && (
                      <Button size="small" variant="transparent" asChild>
                        <a href={`/app/products/${item.product_id}`}>Open</a>
                      </Button>
                    )}
                  </div>
                  {item.open && item.status === "ready" && item.generation && item.review && (
                    <div className="border-t px-4 py-4">
                      {item.existing ? (
                        <ExistingReview
                          productId={item.existing.productId}
                          generation={item.generation}
                          review={item.existing.review}
                          onApplied={() => update(item.group.key, { status: "updated", open: false, product_id: item.existing?.productId })}
                        />
                      ) : (
                        <DraftEditor
                          compact
                          generation={item.generation}
                          review={item.review}
                          onCreated={(productId) => update(item.group.key, { status: "created", open: false, product_id: productId })}
                          onUpdateExisting={async (productId) => {
                            const fresh = await getGeneration(item.generation!.id, productId)
                            if (fresh.review) update(item.group.key, { existing: { productId, review: fresh.review } })
                          }}
                          onDiscard={async () => {
                            await discardGeneration(item.generation!.id).catch(() => undefined)
                            update(item.group.key, { status: "discarded", open: false })
                          }}
                        />
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

// Drafts generated for new products that nobody saved or discarded yet (for
// example after leaving the page mid-review). Shared by all staff.
const UnsavedDrafts = () => {
  const queryClient = useQueryClient()
  const { data } = useQuery({
    queryKey: ["listing-assistant", "unsaved"],
    queryFn: () => listGenerations({ kind: "draft", status: "succeeded", new_products: true, limit: 10 }),
  })
  const [openId, setOpenId] = useState<string | null>(null)
  const [opened, setOpened] = useState<{ generation: Generation; review: Review } | null>(null)
  const [existing, setExisting] = useState<{ productId: string; review: Review } | null>(null)
  const refresh = () => {
    setOpenId(null)
    setOpened(null)
    setExisting(null)
    queryClient.invalidateQueries({ queryKey: ["listing-assistant", "unsaved"] })
  }
  const open = async (id: string) => {
    if (openId === id) {
      refresh()
      return
    }
    setOpenId(id)
    setExisting(null)
    const fresh = await getGeneration(id).catch(() => null)
    setOpened(fresh?.review ? { generation: fresh.generation, review: fresh.review } : null)
  }
  const rows = data?.generations ?? []
  if (!rows.length) return null
  return (
    <div className="flex flex-col gap-y-3 px-6 py-4">
      <Heading level="h2">Unsaved drafts</Heading>
      <ul className="flex flex-col gap-y-2">
        {rows.map((g) => (
          <li key={g.id} className="rounded-lg border">
            <div className="flex items-center gap-x-3 px-4 py-3">
              {g.images[0]?.url ? <img src={g.images[0].url} alt="" className="bg-ui-bg-subtle h-10 w-10 rounded object-contain" /> : null}
              <div className="flex min-w-0 flex-1 flex-col">
                <Text size="small" weight="plus" className="truncate">
                  {g.label ?? "Untitled product"}
                </Text>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {g.images.length} photo{g.images.length === 1 ? "" : "s"}
                  {g.created_at ? ` · ${new Date(g.created_at).toLocaleString()}` : ""}
                  {g.created_by_email ? ` · ${g.created_by_email}` : ""}
                </Text>
              </div>
              <Button size="small" variant="secondary" onClick={() => open(g.id)}>
                {openId === g.id ? "Close" : "Review"}
              </Button>
            </div>
            {openId === g.id && opened && (
              <div className="border-t px-4 py-4">
                {existing ? (
                  <ExistingReview productId={existing.productId} generation={opened.generation} review={existing.review} onApplied={refresh} />
                ) : (
                  <DraftEditor
                    generation={opened.generation}
                    review={opened.review}
                    onCreated={(productId) => {
                      refresh()
                      window.location.assign(`/app/products/${productId}`)
                    }}
                    onUpdateExisting={async (productId) => {
                      const fresh = await getGeneration(g.id, productId).catch(() => null)
                      if (fresh?.review) setExisting({ productId, review: fresh.review })
                    }}
                    onDiscard={async () => {
                      await discardGeneration(g.id).catch(() => undefined)
                      refresh()
                    }}
                  />
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

const ListingAssistantPage = () => {
  const { data: status, isLoading } = useListingStatus()
  return (
    <Container className="divide-y p-0">
      <div className="flex flex-col gap-y-1 px-6 py-4">
        <div className="flex items-center justify-between gap-x-4">
          <Heading level="h1">Listing assistant</Heading>
          {status?.enabled && (
            <Text size="xsmall" className="text-ui-fg-subtle">
              Budget {status.budget.month}: ${status.budget.spent_usd.toFixed(2)} of ${status.budget.limit_usd.toFixed(2)} used
            </Text>
          )}
        </div>
        <Text size="small" className="text-ui-fg-subtle">
          Add new products from photos. Claude reads only what is printed on the packaging and drafts the listing; you
          review and edit everything. Products are created as unpublished drafts with no prices or stock.
        </Text>
      </div>
      <div className="px-6 py-4">
        {!isLoading && status && !status.enabled && (
          <div className="mb-4">
            <DisabledNotice />
          </div>
        )}
        <Tabs defaultValue="single">
          <Tabs.List>
            <Tabs.Trigger value="single">One product</Tabs.Trigger>
            <Tabs.Trigger value="bulk">Many products</Tabs.Trigger>
          </Tabs.List>
          <Tabs.Content value="single" className="pt-4">
            <SingleProduct status={status} />
          </Tabs.Content>
          <Tabs.Content value="bulk" className="pt-4">
            <ManyProducts status={status} />
          </Tabs.Content>
        </Tabs>
      </div>
      <UnsavedDrafts />
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Listing assistant",
  icon: Sparkles,
  nested: "/products",
  rank: 2,
})

export default ListingAssistantPage
