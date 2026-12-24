import { useStaffMe } from "../../lib/staff-api"
import { CampaignResultsPanel } from "../../lib/lifecycle-results"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Newspaper } from "@medusajs/icons"
import { Alert, Badge, Button, Checkbox, Container, Heading, Input, Label, Switch, Text, Textarea, toast, usePrompt } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"
import {
  type Campaign,
  type CampaignPreview,
  getCampaignSummary,
  previewCampaign,
  saveSettings,
  sendCampaignBatch,
  testCampaign,
} from "../../lib/email-api"

const Tile = ({ label, value, detail }: { label: string; value: React.ReactNode; detail?: string }) => (
  <Container className="flex flex-col gap-y-1 px-5 py-4">
    <Text size="small" leading="compact" className="text-ui-fg-subtle">
      {label}
    </Text>
    <span className="text-ui-fg-base text-2xl font-semibold tabular-nums">{value}</span>
    {detail && (
      <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
        {detail}
      </Text>
    )}
  </Container>
)

const EMPTY = { name: "", subject: "", headline: "", body: "", shop_link: true }

/** Blank lines separate paragraphs. */
const toCampaign = (f: typeof EMPTY): Campaign => ({
  name: f.name,
  subject: f.subject,
  headline: f.headline,
  paragraphs: f.body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean),
  shop_link: f.shop_link,
})

const EmailCampaignsPage = () => {
  const me = useStaffMe()
  const canSend = Boolean(me.data?.permissions.includes("email.send"))
  const canConfigure = Boolean(me.data?.permissions.includes("admin.write"))
  const queryClient = useQueryClient()
  const prompt = usePrompt()
  const summary = useQuery({ queryKey: ["email-campaigns"], queryFn: getCampaignSummary })
  const [form, setForm] = useState(EMPTY)
  const [preview, setPreview] = useState<CampaignPreview | null>(null)
  const [previewFor, setPreviewFor] = useState<string>("")
  const [ackFlags, setAckFlags] = useState(false)
  const [progress, setProgress] = useState<{ sent: number; processed: number; failed: number; skipped: number; done: boolean; stopped: boolean } | null>(null)
  const [sending, setSending] = useState(false)
  const stop = useRef(false)

  const snapshot = JSON.stringify(toCampaign(form))
  const previewIsCurrent = preview !== null && previewFor === snapshot
  const data = summary.data

  const toggle = useMutation({
    mutationFn: (enabled: boolean) => saveSettings({ campaigns_enabled: enabled }),
    onSuccess: () => {
      toast.success("Saved")
      queryClient.invalidateQueries({ queryKey: ["email-campaigns"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const doPreview = useMutation({
    mutationFn: () => previewCampaign(toCampaign(form)),
    onSuccess: (p) => {
      setPreview(p)
      setPreviewFor(snapshot)
      setAckFlags(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const doTest = useMutation({
    mutationFn: () => testCampaign(toCampaign(form)),
    onSuccess: (r) => toast.success(`Test sent to ${r.sent} of ${r.addresses} staff address(es)`),
    onError: (e: Error) => toast.error(e.message),
  })

  const send = async () => {
    if (!preview || !data) return
    const confirmed = await prompt({
      title: `Send "${form.subject}" to ${data.audience} people?`,
      description:
        "Only people who confirmed they want news and offers, and have not unsubscribed. Each message is sent once: running it again never mails anyone twice. You can stop between batches.",
      confirmText: "Send",
      cancelText: "Not now",
    })
    if (!confirmed) return
    setSending(true)
    stop.current = false
    const total = { sent: 0, processed: 0, failed: 0, skipped: 0, done: false, stopped: false }
    setProgress(total)
    try {
      let cursor: string | null = null
      for (;;) {
        const batch = await sendCampaignBatch(toCampaign(form), cursor, ackFlags)
        total.sent += batch.sent
        total.processed += batch.processed
        total.failed += batch.failed
        total.skipped += Object.values(batch.skipped).reduce((a, b) => a + b, 0)
        total.done = batch.done
        total.stopped = batch.stopped === "too_many_failures"
        setProgress({ ...total })
        cursor = batch.next_cursor
        if (batch.done || batch.stopped || !cursor || stop.current) break
      }
      if (total.done) toast.success(`Finished: ${total.sent} sent`)
      else if (total.stopped) toast.error("Stopped after repeated failures. Check the email log, then send again to continue.")
      else toast.info("Stopped. Send again to continue where it left off.")
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSending(false)
      queryClient.invalidateQueries({ queryKey: ["email-campaigns"] })
      queryClient.invalidateQueries({ queryKey: ["campaign-results"] })
    }
  }

  const cantSend =
    !canSend ||
    !data?.enabled ||
    !previewIsCurrent ||
    !preview?.sendable ||
    (preview?.screening.flagged && !ackFlags) ||
    (data?.blockers.length ?? 0) > 0 ||
    data?.provider === "none" ||
    data?.audience === 0

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <Heading level="h1">Email campaigns</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          One plain "store news" message to people who confirmed they want news and offers and have not unsubscribed. The words
          are checked against the advertising rules before anything can be tested or sent. Every message carries an unsubscribe
          link and the business address. Email only; nothing is sent while the switch below is off.
        </Text>
      </Container>

      <CampaignResultsPanel />
      {summary.error && <Alert variant="error">{(summary.error as Error).message}</Alert>}
      {data && !data.sends_real_email && (
        <Alert variant="warning">
          {data.provider === "none"
            ? "Email is switched off (EMAIL_PROVIDER=none): nothing can be sent."
            : "Email goes to the server log only (EMAIL_PROVIDER=local): no real email is sent."}
        </Alert>
      )}
      {data && data.blockers.length > 0 && (
        <Alert variant="warning">Promotional email is blocked in production until: {data.blockers.join("; ")}.</Alert>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Container className="flex items-center gap-x-3 px-5 py-4">
          <Switch
            id="campaigns-enabled"
            checked={data?.enabled ?? false}
            disabled={!canConfigure || !data || toggle.isPending}
            onCheckedChange={(v) => toggle.mutate(v)}
          />
          <div>
            <Label htmlFor="campaigns-enabled" size="small" weight="plus">
              Allow email campaigns
            </Label>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Off by default. Needs the owner's go-ahead on which messages may be sent.
            </Text>
          </div>
        </Container>
        <Tile
          label="People who would get it"
          value={data ? data.audience : "-"}
          detail="Confirmed marketing consent, not unsubscribed"
        />
        <Tile
          label="Staff test addresses"
          value={data ? data.test_addresses : "-"}
          detail="From EMAIL_DEV_ALLOWLIST in the server settings"
        />
      </div>

      <Container className="flex flex-col gap-4 px-6 py-4">
        <Heading level="h2">Message</Heading>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-y-1">
            <Label htmlFor="c-name" size="small" weight="plus">
              Campaign name (staff only)
            </Label>
            <Input id="c-name" value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <Text size="xsmall" className="text-ui-fg-subtle">
              A name is one campaign: using it again never mails the same person twice. Use a new name for a new message.
            </Text>
          </div>
          <div className="flex flex-col gap-y-1">
            <Label htmlFor="c-subject" size="small" weight="plus">
              Subject
            </Label>
            <Input id="c-subject" value={form.subject} maxLength={90} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          </div>
          <div className="flex flex-col gap-y-1 md:col-span-2">
            <Label htmlFor="c-headline" size="small" weight="plus">
              Headline
            </Label>
            <Input id="c-headline" value={form.headline} maxLength={80} onChange={(e) => setForm({ ...form, headline: e.target.value })} />
          </div>
          <div className="flex flex-col gap-y-1 md:col-span-2">
            <Label htmlFor="c-body" size="small" weight="plus">
              Text
            </Label>
            <Textarea id="c-body" rows={8} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
            <Text size="xsmall" className="text-ui-fg-subtle">
              Plain text. Leave a blank line between paragraphs (up to 6). No prices, discounts, effects, health or strength
              claims, links or contact details: those are blocked.
            </Text>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="c-shop" checked={form.shop_link} onCheckedChange={(v) => setForm({ ...form, shop_link: v === true })} />
            <Label htmlFor="c-shop" size="small">
              Add a "Visit the shop" button
            </Label>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="small" variant="secondary" disabled={!canSend} isLoading={doPreview.isPending} onClick={() => doPreview.mutate()}>
            Check and preview
          </Button>
        </div>
      </Container>

      {preview && (
        <Container className="flex flex-col gap-3 px-6 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <Heading level="h2">Preview</Heading>
            {!previewIsCurrent && <Badge color="orange">The text changed: check it again</Badge>}
            {previewIsCurrent && preview.sendable && !preview.screening.flagged && <Badge color="green">Passes the advertising check</Badge>}
            {previewIsCurrent && preview.screening.blocked && <Badge color="red">Blocked: change the words</Badge>}
            {typeof preview.already_sent === "number" && preview.already_sent > 0 && (
              <Badge color="grey">{preview.already_sent} already sent under this name</Badge>
            )}
          </div>
          {preview.screening.violations.length > 0 && (
            <ul className="list-disc pl-5">
              {preview.screening.violations.map((v, i) => (
                <li key={`${v.rule}-${i}`}>
                  <Text size="small">
                    <strong>{v.severity === "block" ? "Blocked" : "Double check"}</strong>: "{v.match}" - {v.message}
                  </Text>
                </li>
              ))}
            </ul>
          )}
          {preview.screening.flagged && !preview.screening.blocked && (
            <div className="flex items-center gap-2">
              <Checkbox id="c-ack" checked={ackFlags} onCheckedChange={(v) => setAckFlags(v === true)} />
              <Label htmlFor="c-ack" size="small">
                I read the words to double check and they are fine to send.
              </Label>
            </div>
          )}
          <Text size="small" weight="plus">
            Subject: {preview.subject}
          </Text>
          <iframe
            title="Email preview"
            sandbox=""
            srcDoc={preview.html}
            className="h-[520px] w-full rounded-md border border-ui-border-base bg-white"
          />
          <details>
            <summary className="cursor-pointer text-ui-fg-interactive">Plain-text version</summary>
            <pre className="whitespace-pre-wrap pt-2 text-xs">{preview.text}</pre>
          </details>
          <Text size="xsmall" className="text-ui-fg-subtle">
            Each person's copy has their own unsubscribe link; the preview shows a stand-in.
          </Text>
        </Container>
      )}

      <Container className="flex flex-col gap-3 px-6 py-4">
        <Heading level="h2">Send</Heading>
        {!data?.enabled && <Text size="small">A test to staff works any time. An owner or manager must enable campaigns after approval before sending to customers.</Text>}
        <div className="flex flex-wrap gap-2">
          <Button
            size="small"
            variant="secondary"
            isLoading={doTest.isPending}
            disabled={!canSend || !previewIsCurrent || !preview?.sendable || (data?.test_addresses ?? 0) === 0}
            onClick={() => doTest.mutate()}
          >
            Send a test to staff
          </Button>
          <Button size="small" isLoading={sending} disabled={cantSend || sending} onClick={send}>
            Send to {data ? data.audience : "..."} people
          </Button>
          {sending && (
            <Button size="small" variant="secondary" onClick={() => (stop.current = true)}>
              Stop after this batch
            </Button>
          )}
        </div>
        {(data?.test_addresses ?? 0) === 0 && (
          <Text size="xsmall" className="text-ui-fg-subtle">
            No staff test address is set. Add one to EMAIL_DEV_ALLOWLIST to send a test.
          </Text>
        )}
        {progress && (
          <Text size="small" aria-live="polite">
            {progress.done ? "Finished. " : sending ? "Sending. " : "Paused. "}
            {progress.sent} sent, {progress.skipped} skipped (already sent or changed their mind), {progress.failed} failed, out of{" "}
            {progress.processed} looked at.
            {progress.stopped ? " Stopped after repeated failures: see the Email log." : ""}
          </Text>
        )}
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Email campaigns",
  icon: Newspaper,
  nested: "/promotions",
})

export default EmailCampaignsPage
