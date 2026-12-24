import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ChatBubbleLeftRight } from "@medusajs/icons"
import { Badge, Button, Checkbox, Container, Heading, Input, Label, Table, Text, Textarea, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import {
  createTestimonial,
  deleteTestimonial,
  listReviews,
  listTestimonials,
  moderateReview,
  screenTestimonialText,
  type Screening,
  updateTestimonial,
  type ReviewRow,
  type Testimonial,
} from "./reviews-api"

type Tab = "pending" | "approved" | "rejected" | "testimonials"

const PAGE = 25

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "pending", label: "Waiting" },
  { id: "approved", label: "Published" },
  { id: "rejected", label: "Rejected" },
  { id: "testimonials", label: "Home page testimonials" },
]

const Stars = ({ n }: { n: number }) => (
  <span aria-label={`${n} out of 5 stars`} className="font-mono text-ui-fg-base">
    {"*".repeat(n)}
    <span className="text-ui-fg-muted">{"*".repeat(5 - n)}</span>
  </span>
)

const ReviewCard = ({ review, onFeature }: { review: ReviewRow; onFeature: (r: ReviewRow) => void }) => {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(review.title ?? "")
  const [body, setBody] = useState(review.body)
  const [note, setNote] = useState(review.staff_note ?? "")
  const [ack, setAck] = useState(false)
  const violations = review.screening?.violations ?? []
  const blocked = review.screening?.blocked ?? false

  const run = useMutation({
    mutationFn: (payload: Record<string, unknown>) => moderateReview(review.id, payload),
    onSuccess: () => {
      toast.success("Saved")
      setEditing(false)
      queryClient.invalidateQueries({ queryKey: ["reviews"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Container className="flex flex-col gap-y-3 p-4" data-testid="review-card">
      <div className="flex flex-wrap items-center gap-2">
        <Text weight="plus">{review.product_title ?? review.product_id}</Text>
        <Stars n={review.rating} />
        <Text size="small" className="text-ui-fg-subtle">
          {review.display_name} · {new Date(review.created_at).toLocaleDateString()}
        </Text>
        {review.report_count > 0 ? <Badge color="red">{review.report_count} report(s)</Badge> : null}
        {review.screening?.flagged ? <Badge color={blocked ? "red" : "orange"}>{blocked ? "Blocked by screening" : "Flagged"}</Badge> : <Badge color="green">Screening clear</Badge>}
      </div>

      {editing ? (
        <div className="flex flex-col gap-y-2">
          <Input aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" />
          <Textarea aria-label="Review text" rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
          <Text size="xsmall" className="text-ui-fg-subtle">
            Delete the disallowed words only: staff cannot add or change words. The page then shows "Edited by Rapid Fire for our posting rules".
          </Text>
        </div>
      ) : (
        <div className="flex flex-col gap-y-1">
          {review.title ? <Text weight="plus">{review.title}</Text> : null}
          <Text>{review.body}</Text>
        </div>
      )}

      {review.original_body ? (
        <Text size="small" className="text-ui-fg-subtle">
          Edited by staff. The customer wrote: {review.original_title ? `"${review.original_title}". ` : ""}"{review.original_body}"
        </Text>
      ) : null}

      {violations.length ? (
        <ul className="flex flex-col gap-y-1">
          {violations.map((v, i) => (
            <li key={`${v.rule}-${v.match}-${i}`} className="flex items-center gap-x-2">
              <Badge color={v.severity === "block" ? "red" : "orange"}>{v.severity}</Badge>
              <Text size="small">
                "{v.match}": {v.message}
              </Text>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-col gap-y-1">
        <Label size="small">Staff note (private)</Label>
        <Input aria-label="Staff note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why rejected, what was edited..." />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {review.status === "pending" ? (
          <>
            {!editing ? (
              <Button size="small" variant="secondary" onClick={() => setEditing(true)}>
                Edit text
              </Button>
            ) : (
              <Button size="small" variant="secondary" isLoading={run.isPending} onClick={() => run.mutate({ title: title || null, body, staff_note: note || null })}>
                Save text
              </Button>
            )}
            {review.screening?.flagged && !blocked ? (
              <div className="flex items-center gap-x-2">
                <Checkbox id={`ack-${review.id}`} checked={ack} onCheckedChange={(v) => setAck(v === true)} />
                <Label htmlFor={`ack-${review.id}`} size="small">
                  I read the flags
                </Label>
              </div>
            ) : null}
            <Button
              size="small"
              isLoading={run.isPending}
              disabled={editing}
              onClick={() => run.mutate({ action: "approve", acknowledge_flags: ack, staff_note: note || null })}
            >
              Approve
            </Button>
            <Button size="small" variant="danger" isLoading={run.isPending} onClick={() => run.mutate({ action: "reject", staff_note: note || null })}>
              Reject
            </Button>
          </>
        ) : null}
        {review.status === "approved" ? (
          <>
            <Button size="small" variant="secondary" isLoading={run.isPending} onClick={() => run.mutate({ action: "unpublish", staff_note: note || null })}>
              Unpublish
            </Button>
            <Button size="small" variant="secondary" onClick={() => onFeature(review)}>
              Feature as testimonial
            </Button>
          </>
        ) : null}
        {review.status === "rejected" ? (
          <Button size="small" variant="secondary" isLoading={run.isPending} onClick={() => run.mutate({ action: "approve", acknowledge_flags: ack, staff_note: note || null })}>
            Approve after all
          </Button>
        ) : null}
      </div>
    </Container>
  )
}

const TestimonialForm = ({ initial, onDone }: { initial?: Partial<Testimonial>; onDone: () => void }) => {
  const queryClient = useQueryClient()
  const [quote, setQuote] = useState(initial?.quote ?? "")
  const [author, setAuthor] = useState(initial?.author_name ?? "")
  const [consent, setConsent] = useState(initial?.consent_confirmed ?? false)
  const [published, setPublished] = useState(initial?.published ?? false)
  const [screening, setScreening] = useState<Screening>(initial?.screening ?? null)
  // Strict screening findings (price, deal, free, giveaway and delivery claims block here), shown as you type.
  useEffect(() => {
    if (quote.trim().length < 10) {
      setScreening(null)
      return
    }
    const t = setTimeout(() => {
      screenTestimonialText(quote, author)
        .then((r) => setScreening(r.screening))
        .catch(() => undefined)
    }, 400)
    return () => clearTimeout(t)
  }, [quote, author])
  const save = useMutation({
    mutationFn: () => {
      const payload = { quote, author_name: author, consent_confirmed: consent, published, source_review_id: initial?.source_review_id ?? null }
      return initial?.id ? updateTestimonial(initial.id, payload) : createTestimonial(payload)
    },
    onSuccess: () => {
      toast.success("Testimonial saved")
      queryClient.invalidateQueries({ queryKey: ["testimonials"] })
      onDone()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  return (
    <Container className="flex flex-col gap-y-3 p-4">
      <Heading level="h3">{initial?.id ? "Edit testimonial" : "New testimonial"}</Heading>
      <Textarea aria-label="Quote" rows={3} value={quote} onChange={(e) => setQuote(e.target.value)} placeholder="Quote (10 to 400 characters)" />
      {screening?.violations.length ? (
        <ul className="flex flex-col gap-y-1" data-testid="testimonial-screening">
          {screening.violations.map((v, i) => (
            <li key={`${v.rule}-${v.match}-${i}`} className="flex items-center gap-x-2">
              <Badge color={v.severity === "block" ? "red" : "orange"}>{v.severity}</Badge>
              <Text size="small">
                "{v.match}": {v.message}
              </Text>
            </li>
          ))}
        </ul>
      ) : screening ? (
        <Text size="small" className="text-ui-fg-subtle">
          Screening clear.
        </Text>
      ) : null}
      <Input aria-label="Name" value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="First name and last initial, for example Alex R." />
      <div className="flex items-center gap-x-2">
        <Checkbox id="t-consent" checked={consent} onCheckedChange={(v) => setConsent(v === true)} />
        <Label htmlFor="t-consent" size="small">
          The customer agreed to this being shown on the website
        </Label>
      </div>
      <Text size="xsmall" className="text-ui-fg-subtle">
        Testimonials are for the website only: not for social posts, ads or other channels.
      </Text>
      <div className="flex items-center gap-x-2">
        <Checkbox id="t-pub" checked={published} onCheckedChange={(v) => setPublished(v === true)} />
        <Label htmlFor="t-pub" size="small">
          Show on the home page
        </Label>
      </div>
      <div className="flex gap-x-2">
        <Button size="small" isLoading={save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
        <Button size="small" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
      <Text size="xsmall" className="text-ui-fg-subtle">
        The quote goes through the same compliance screening as reviews: no health, effect, potency or youth-appeal claims, and no contact details.
      </Text>
    </Container>
  )
}

const Testimonials = ({ seed, clearSeed }: { seed: Partial<Testimonial> | null; clearSeed: () => void }) => {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<Partial<Testimonial> | "new" | null>(seed ? seed : null)
  const { data } = useQuery({ queryKey: ["testimonials"], queryFn: listTestimonials })
  const toggle = useMutation({
    mutationFn: (t: Testimonial) => updateTestimonial(t.id, { published: !t.published }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["testimonials"] }),
    onError: (e: Error) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: (id: string) => deleteTestimonial(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["testimonials"] }),
  })
  const done = () => {
    setEditing(null)
    clearSeed()
  }
  return (
    <div className="flex flex-col gap-y-3">
      {editing ? <TestimonialForm initial={editing === "new" ? undefined : editing} onDone={done} /> : <div><Button size="small" onClick={() => setEditing("new")}>Add testimonial</Button></div>}
      {(data?.testimonials ?? []).map((t) => (
        <Container key={t.id} className="flex flex-col gap-y-2 p-4">
          <Text>"{t.quote}"</Text>
          <div className="flex flex-wrap items-center gap-2">
            <Text size="small" className="text-ui-fg-subtle">
              {t.author_name}
            </Text>
            <Badge color={t.published ? "green" : "grey"}>{t.published ? "On home page" : "Hidden"}</Badge>
            {!t.consent_confirmed ? <Badge color="orange">No consent recorded</Badge> : null}
            <Button size="small" variant="secondary" onClick={() => setEditing(t)}>
              Edit
            </Button>
            <Button size="small" variant="secondary" isLoading={toggle.isPending} onClick={() => toggle.mutate(t)}>
              {t.published ? "Hide" : "Show"}
            </Button>
            <Button size="small" variant="danger" onClick={() => remove.mutate(t.id)}>
              Delete
            </Button>
          </div>
        </Container>
      ))}
      {data && !data.testimonials.length ? <Text className="text-ui-fg-subtle">No testimonials yet. The home page shows none until you add and publish one.</Text> : null}
    </div>
  )
}

const ReviewsPage = () => {
  const [tab, setTab] = useState<Tab>("pending")
  const [q, setQ] = useState("")
  const [seed, setSeed] = useState<Partial<Testimonial> | null>(null)
  const status = tab === "testimonials" ? "pending" : tab
  const [offset, setOffset] = useState(0)
  const { data, isLoading } = useQuery({
    queryKey: ["reviews", status, q, offset],
    queryFn: () => listReviews(status, q, offset, PAGE),
    enabled: tab !== "testimonials",
  })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (data?.reviews.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, data?.reviews.length, data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [data?.reviews.length, data?.count, offset])
  const counts = data?.counts
  // A new tab or search starts again at the first page.
  useEffect(() => setOffset(0), [status, q])

  const feature = (r: ReviewRow) => {
    setSeed({ quote: r.body.slice(0, 400), author_name: r.display_name === "Verified customer" ? "" : r.display_name, source_review_id: r.id })
    setTab("testimonials")
  }

  return (
    <div className="flex flex-col gap-y-4">
      <Container className="p-6">
        <Heading level="h1">Reviews</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Only customers with a paid order for the product can write a review. Nothing is public until you approve it. Text is screened against the
          compliance rules (no health, effect, potency or youth-appeal claims, no contact details); a blocked review must be edited or rejected.
        </Text>
        <div className="mt-4 flex flex-wrap gap-2" role="tablist">
          {TABS.map((t) => (
            <Button key={t.id} role="tab" aria-selected={tab === t.id} size="small" variant={tab === t.id ? "primary" : "secondary"} onClick={() => setTab(t.id)}>
              {t.label}
              {counts && t.id !== "testimonials" ? ` (${counts[t.id]})` : ""}
            </Button>
          ))}
        </div>
        {tab !== "testimonials" ? (
          <div className="mt-3 max-w-sm">
            <Input aria-label="Search reviews" placeholder="Search product, text or name" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        ) : null}
      </Container>

      {tab === "testimonials" ? (
        <Testimonials seed={seed} clearSeed={() => setSeed(null)} />
      ) : isLoading ? (
        <Text>Loading...</Text>
      ) : (
        <div className="flex flex-col gap-y-3">
          {(data?.reviews ?? []).map((r) => (
            <ReviewCard key={`${r.id}-${r.status}-${r.body}`} review={r} onFeature={feature} />
          ))}
          {data && !data.reviews.length ? <Text className="text-ui-fg-subtle">Nothing here.</Text> : null}
          {data && data.count > PAGE ? (
            <Table.Pagination
              count={data.count}
              pageSize={PAGE}
              pageIndex={Math.floor(offset / PAGE)}
              pageCount={Math.max(1, Math.ceil(data.count / PAGE))}
              canPreviousPage={offset > 0}
              canNextPage={offset + PAGE < data.count}
              previousPage={() => setOffset(Math.max(0, offset - PAGE))}
              nextPage={() => setOffset(offset + PAGE)}
            />
          ) : null}
        </div>
      )}
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Reviews",
  icon: ChatBubbleLeftRight,
  nested: "/promotions",
  rank: 4,
})

export default ReviewsPage
