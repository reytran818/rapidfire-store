import { applyAdminChange, checkTestimonialPublishable, type ReviewRow } from "../admin-flow"
import {
  REPORTS_TO_UNPUBLISH,
  countsTowardPendingLimit,
  decideModeration,
  isRemovalOnly,
  reportsSince,
  statusAfterReport,
  toPublicReview,
  validateReviewInput,
  verifiedReportsSince,
} from "../moderation"
import { rateAddress } from "../ip"
import { reporterKey } from "../service"
import { screenReviewText } from "../compliance"

const clean = screenReviewText("The package arrived sealed and the label matched.")
const flagged = screenReviewText("Good value for the price")
const blocked = screenReviewText("This helped my sleep")

describe("validateReviewInput", () => {
  it("accepts a rating 1-5 and sane text, normalising whitespace", () => {
    const r = validateReviewInput({ rating: "4", title: "  Nice   jar ", body: "Sealed   and tidy, as described." })
    expect(r).toEqual({ ok: true, value: { rating: 4, title: "Nice jar", body: "Sealed and tidy, as described." } })
  })
  it("rejects bad ratings and short or long text", () => {
    expect(validateReviewInput({ rating: 0, body: "long enough text" }).ok).toBe(false)
    expect(validateReviewInput({ rating: 6, body: "long enough text" }).ok).toBe(false)
    expect(validateReviewInput({ rating: 3.5, body: "long enough text" }).ok).toBe(false)
    expect(validateReviewInput({ rating: "x", body: "long enough text" }).ok).toBe(false)
    expect(validateReviewInput({ rating: 5, body: "short" }).ok).toBe(false)
    expect(validateReviewInput({ rating: 5, body: "x".repeat(1501) }).ok).toBe(false)
    expect(validateReviewInput({ rating: 5, title: "t".repeat(81), body: "long enough text" }).ok).toBe(false)
    expect(validateReviewInput({ rating: 5 }).ok).toBe(false)
  })
})

describe("decideModeration", () => {
  const base = { current: "pending" as const, acknowledgeFlags: false }
  it("approves clean text", () => {
    expect(decideModeration({ ...base, action: "approve", screening: clean })).toEqual({ ok: true, status: "approved" })
  })
  it("refuses to approve text with a block finding, even when flags are acknowledged", () => {
    const r = decideModeration({ ...base, action: "approve", screening: blocked, acknowledgeFlags: true })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.code).toBe("blocked")
  })
  it("needs acknowledgement for flag-only findings", () => {
    const r = decideModeration({ ...base, action: "approve", screening: flagged })
    expect(r.ok === false && r.code).toBe("needs_acknowledgement")
    expect(decideModeration({ ...base, action: "approve", screening: flagged, acknowledgeFlags: true })).toEqual({ ok: true, status: "approved" })
  })
  it("reject always works; unpublish only on approved", () => {
    expect(decideModeration({ ...base, action: "reject", screening: blocked })).toEqual({ ok: true, status: "rejected" })
    expect(decideModeration({ ...base, action: "unpublish", screening: clean }).ok).toBe(false)
    expect(decideModeration({ ...base, current: "approved", action: "unpublish", screening: clean })).toEqual({ ok: true, status: "pending" })
    expect(decideModeration({ ...base, current: "approved", action: "approve", screening: clean }).ok).toBe(false)
  })
})

describe("statusAfterReport", () => {
  it("unpublishes an approved review at the threshold only", () => {
    expect(statusAfterReport("approved", REPORTS_TO_UNPUBLISH - 1)).toBe("approved")
    expect(statusAfterReport("approved", REPORTS_TO_UNPUBLISH)).toBe("pending")
    expect(statusAfterReport("pending", 99)).toBe("pending")
    expect(statusAfterReport("rejected", 99)).toBe("rejected")
  })
})

describe("toPublicReview", () => {
  const row = { id: "rev_1", status: "approved", rating: 5, title: null, body: "Fine.", display_name: "Alex R.", created_at: "2026-10-01T00:00:00Z" }
  it("returns only the public fields", () => {
    const withPrivate = { ...row, customer_id: "cus_1", order_id: "order_1", screening: {}, staff_note: "x" }
    const pub = toPublicReview(withPrivate)
    expect(Object.keys(pub).sort()).toEqual(["body", "created_at", "display_name", "edited", "id", "rating", "title"])
    expect(pub.edited).toBe(false)
  })
  it("marks a review staff changed as edited", () => {
    expect(toPublicReview({ ...row, original_body: "what the customer wrote" }).edited).toBe(true)
    expect(toPublicReview({ ...row, original_body: null }).edited).toBe(false)
  })
  it("refuses anything that is not approved", () => {
    for (const status of ["pending", "rejected"]) expect(() => toPublicReview({ ...row, status })).toThrow()
  })
})

describe("applyAdminChange", () => {
  const row = (over: Partial<ReviewRow> = {}): ReviewRow => ({
    id: "rev_1",
    status: "pending",
    rating: 4,
    title: null,
    body: "This helped my sleep a lot, honestly.",
    original_title: null,
    original_body: null,
    staff_note: null,
    ...over,
  })

  it("re-screens edited text before deciding, and keeps the customer's original", () => {
    const refused = applyAdminChange(row(), { action: "approve" }, "user_1")
    expect(refused.ok).toBe(false)
    const edited = applyAdminChange(row({ body: "This helped my sleep a lot, honestly, and the jar was sealed." }), { body: "This a lot, honestly, and the jar was sealed.", action: "approve" }, "user_1")
    expect(edited.ok).toBe(true)
    if (edited.ok) {
      expect(edited.patch.status).toBe("approved")
      expect(edited.patch.original_body).toBe("This helped my sleep a lot, honestly, and the jar was sealed.")
      expect(edited.patch.moderated_by).toBe("user_1")
    }
  })

  it("does not overwrite the original on a second edit", () => {
    const r = applyAdminChange(row({ original_body: "first version of it here", body: "first version of it" }), { body: "first version it" }, "user_1")
    expect(r.ok && "original_body" in r.patch).toBe(false)
  })

  it("lets staff only REMOVE words: adding or changing a word is refused", () => {
    const original = row({ body: "This helped my sleep a lot, honestly, and the jar was sealed." })
    const added = applyAdminChange(original, { body: "This was a good product, honestly, and the jar was sealed." }, "user_1")
    expect(added.ok).toBe(false)
    expect(!added.ok && added.code).toBe("invalid")
    const reworded = applyAdminChange(original, { body: "This helped my rest a lot, honestly, and the jar was sealed." }, "user_1")
    expect(reworded.ok).toBe(false)
    const removed = applyAdminChange(original, { body: "This helped my a lot, honestly, and the jar was sealed." }, "user_1")
    expect(removed.ok).toBe(true)
    // the title follows the same rule: a title the customer never wrote cannot be added
    expect(applyAdminChange(row(), { title: "Added by staff" }, "user_1").ok).toBe(false)
  })

  it("will not edit the text of a published review", () => {
    const r = applyAdminChange(row({ status: "approved" }), { body: "Changed after publishing, quietly." }, "user_1")
    expect(r.ok).toBe(false)
  })

  it("rejects without screening getting in the way, and records who", () => {
    const r = applyAdminChange(row(), { action: "reject", staff_note: "health claim" }, "user_2")
    expect(r.ok && r.patch.status).toBe("rejected")
    expect(r.ok && r.patch.staff_note).toBe("health claim")
  })
})

describe("checkTestimonialPublishable", () => {
  const ok = { quote: "Everything arrived sealed and tidy.", author_name: "Alex R.", consent_confirmed: true, published: true }
  it("publishes with consent and a clean quote", () => {
    expect(checkTestimonialPublishable(ok)).toEqual({ ok: true })
  })
  it("needs confirmed consent to publish, not to draft", () => {
    expect(checkTestimonialPublishable({ ...ok, consent_confirmed: false }).ok).toBe(false)
    expect(checkTestimonialPublishable({ ...ok, consent_confirmed: false, published: false })).toEqual({ ok: true })
  })
  it("refuses deal, giveaway and delivery language in a testimonial", () => {
    expect(checkTestimonialPublishable({ ...ok, quote: "A free gift and a great deal with my order!" }).ok).toBe(false)
    expect(checkTestimonialPublishable({ ...ok, quote: "Delivered in 20 minutes, same day." }).ok).toBe(false)
  })
  it("refuses blocked text, contact details in the name, and full names", () => {
    expect(checkTestimonialPublishable({ ...ok, quote: "It cured my insomnia, honestly." }).ok).toBe(false)
    expect(checkTestimonialPublishable({ ...ok, author_name: "alex@example.com" }).ok).toBe(false)
    expect(checkTestimonialPublishable({ ...ok, author_name: "Alex Maria Rivera" }).ok).toBe(false)
  })
})

describe("isRemovalOnly", () => {
  it("accepts removals and case or punctuation changes, refuses additions and reordering", () => {
    expect(isRemovalOnly("I loved the jar, truly!", "loved the jar")).toBe(true)
    expect(isRemovalOnly("a b c", "a c")).toBe(true)
    expect(isRemovalOnly("a b c", "a b c")).toBe(true)
    expect(isRemovalOnly("a b c", "a x c")).toBe(false)
    expect(isRemovalOnly("a b c", "c a")).toBe(false)
    expect(isRemovalOnly("a b", "a b b")).toBe(false)
    expect(isRemovalOnly("a b", "")).toBe(true)
    expect(isRemovalOnly(null, "a")).toBe(false)
  })
})

describe("report-abuse takedown", () => {
  const T = (m: number) => new Date(Date.UTC(2026, 9, 11, 12, m)).toISOString()
  const rep = (key: string, m: number) => ({ reporter_key: key, created_at: T(m) })
  const v = (n: number) => reporterKey("verified", `cus_${n}`)

  it("keys a reader by the IPv6 /64, so rotating addresses inside it is one reader", () => {
    expect(rateAddress("2001:db8:aaaa:bbbb:1111:2222:3333:4444")).toBe(rateAddress("2001:db8:aaaa:bbbb:ffff::1"))
    expect(rateAddress("2001:db8:aaaa:bbbb::1")).toBe("2001:db8:aaaa:bbbb")
    expect(rateAddress("2001:db8:aaaa:cccc::1")).not.toBe("2001:db8:aaaa:bbbb")
    expect(rateAddress("203.0.113.9")).toBe("203.0.113.9")
    expect(reporterKey("ip", rateAddress("2001:db8:1:2::a"))).toBe(reporterKey("ip", rateAddress("2001:db8:1:2:9:9:9:9")))
  })

  it("signed-out reports never pull a review, however many distinct addresses", () => {
    const reports = Array.from({ length: 10 }, (_, i) => rep(reporterKey("ip", `203.0.113.${i}`), 1 + i))
    expect(reportsSince(reports, null)).toBe(10)
    expect(verifiedReportsSince(reports, null)).toBe(0)
    expect(statusAfterReport("approved", verifiedReportsSince(reports, null))).toBe("approved")
  })

  it("signed-in readers without a paid order for the product do not count either", () => {
    const reports = [1, 2, 3].map((n) => rep(reporterKey("customer", `cus_${n}`), n))
    expect(verifiedReportsSince(reports, null)).toBe(0)
  })

  it("three DISTINCT verified readers pull an approved review; the same reader three times does not", () => {
    expect(statusAfterReport("approved", verifiedReportsSince([1, 2, 3].map((n) => rep(v(n), n)), null))).toBe("pending")
    expect(verifiedReportsSince([rep(v(1), 1), rep(v(1), 2), rep(v(1), 3)], null)).toBe(1)
  })

  it("after a staff re-approval only NEWER reports count: one new report does not re-pull it", () => {
    const old = [1, 2, 3].map((n) => rep(v(n), n)) // reported before the re-approval at minute 10
    const fresh = [rep(v(4), 11)]
    expect(verifiedReportsSince([...old, ...fresh], T(10))).toBe(1)
    expect(statusAfterReport("approved", verifiedReportsSince([...old, ...fresh], T(10)))).toBe("approved")
    expect(reportsSince([...old, ...fresh], T(10))).toBe(1)
  })

  it("a review pulled by reports does not count toward the customer's pending limit", () => {
    expect(countsTowardPendingLimit({ status: "pending", moderated_at: null })).toBe(true)
    expect(countsTowardPendingLimit({ status: "pending", moderated_at: T(10) })).toBe(false)
    expect(countsTowardPendingLimit({ status: "approved", moderated_at: T(10) })).toBe(false)
  })
})
