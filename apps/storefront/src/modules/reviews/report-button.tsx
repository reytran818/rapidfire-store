"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { reportReview } from "@lib/data/review-actions"
import { useState, useTransition } from "react"

const REASONS = [
  { value: "health_claim", label: "Makes a health or effect claim" },
  { value: "personal_info", label: "Shows personal information" },
  { value: "spam", label: "Spam or advertising" },
  { value: "offensive", label: "Offensive" },
  { value: "other", label: "Something else" },
]

/** "Report" on a review: pick a reason, send. Three distinct reports send an approved review back to staff. */
export default function ReportButton({ reviewId }: { reviewId: string }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState(REASONS[0].value)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const requests = useRequestGeneration([reviewId, open])
  if (message) {
    return (
      <p className="text-note text-fg-muted" role="status">
        {message}
      </p>
    )
  }
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-[44px] items-center rounded-btn px-1 text-note font-bold text-fg-muted underline underline-offset-4 hover:text-fg"
        aria-label="Report this review"
      >
        Report
      </button>
    )
  }
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        setError(null)
        const current = requests.begin()
        start(async () => {
          try {
            const result = await reportReview(reviewId, reason)
            if (!current()) return
            if (result.ok) setMessage(result.message)
            else setError(result.message)
          } catch {
            if (!current()) return
            setError("We could not send that report. Please try again.")
          }
        })
      }}
    >
      {error && <p role="alert" className="text-danger">{error}</p>}
      <label className="sr-only" htmlFor={`report-${reviewId}`}>
        Reason for reporting
      </label>
      <select
        id={`report-${reviewId}`}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="min-h-11 rounded-btn border border-hairline-strong bg-canvas px-2 text-body text-fg"
      >
        {REASONS.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
      <button
        type="submit"
        disabled={pending}
        className="min-h-11 rounded-btn border border-hairline-strong bg-panel px-4 font-display text-body font-bold text-fg hover:bg-panel-raised disabled:opacity-50"
      >
        Send report
      </button>
      <button type="button" onClick={() => setOpen(false)} className="min-h-11 px-2 text-body text-fg-muted underline underline-offset-4">
        Cancel
      </button>
    </form>
  )
}
