import { Badge, Button, Container, Heading, Text, toast, usePrompt } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { formatDateTime, getBrief, writeBrief } from "../forecast-api"

// The weekly buying brief (Mondays 08:00 Los Angeles, emailed to STAFF_ALERT_EMAILS).
export const BriefPanel = () => {
  const prompt = usePrompt()
  const [busy, setBusy] = useState<"write" | "send" | null>(null)
  const { data, refetch, isLoading } = useQuery({ queryKey: ["forecast-brief"], queryFn: getBrief })
  const brief = data?.brief ?? null

  const run = async (send: boolean) => {
    if (send) {
      const ok = await prompt({
        title: "Email this week's brief?",
        description: "It goes to every address in STAFF_ALERT_EMAILS, once per week.",
        confirmText: "Email it",
        cancelText: "Cancel",
      })
      if (!ok) return
    }
    setBusy(send ? "send" : "write")
    try {
      const { brief: next } = await writeBrief(send)
      if (send) {
        const e = next.email
        toast.success(e ? `Brief emailed: ${e.sent} sent, ${e.skipped} skipped, ${e.failed} failed` : "Brief written")
      } else {
        toast.success(next.source === "ai" ? "Brief written (AI wording, numbers checked)" : "Brief written")
      }
      await refetch()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const aiNote = (() => {
    if (!brief?.ai) return null
    switch (brief.ai.status) {
      case "used":
        return "Worded by AI; every number was checked against the forecast."
      case "disabled":
        return "AI is off, so this is the standard wording."
      case "rejected_numbers":
        return `The AI wording used numbers not in the forecast (${(brief.ai.unknown_numbers ?? []).join(", ")}), so the standard wording is shown.`
      default:
        return `The AI wording was not available (${brief.ai.status}), so the standard wording is shown.`
    }
  })()

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-4">
        <div>
          <Heading level="h2">Weekly buying brief</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            {brief
              ? `Week of ${brief.week_key} · written ${formatDateTime(brief.built_at)}${brief.email ? ` · emailed to ${brief.email.sent} of ${brief.email.recipients}` : " · not emailed yet"}`
              : "Written every Monday at 8:00 (Los Angeles) and emailed to staff."}
          </Text>
        </div>
        <div className="flex items-center gap-2">
          {brief && <Badge color={brief.source === "ai" ? "purple" : "grey"} size="2xsmall">{brief.source === "ai" ? "AI wording" : "Standard wording"}</Badge>}
          <Button size="small" variant="secondary" onClick={() => run(false)} isLoading={busy === "write"} disabled={busy !== null}>
            Write now
          </Button>
          <Button size="small" variant="secondary" onClick={() => run(true)} isLoading={busy === "send"} disabled={busy !== null}>
            Email staff
          </Button>
        </div>
      </div>
      <div className="px-6 py-4">
        {isLoading ? (
          <Text size="small" className="text-ui-fg-subtle">Loading...</Text>
        ) : brief ? (
          <>
            <pre className="whitespace-pre-wrap font-sans text-sm leading-6 text-ui-fg-base">{brief.text}</pre>
            {aiNote && (
              <Text size="xsmall" className="mt-3 text-ui-fg-muted">
                {aiNote}
              </Text>
            )}
          </>
        ) : (
          <Text size="small" className="text-ui-fg-subtle">No brief yet. Use "Write now" to see this week's.</Text>
        )}
      </div>
    </Container>
  )
}
