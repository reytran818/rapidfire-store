import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Envelope } from "@medusajs/icons"
import { Alert, Badge, Button, Container, Heading, Input, Label, Select, Switch, Table, Text, toast } from "@medusajs/ui"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { getEmailLog, getSettings, type LifecycleSettings, retryEmail, saveSettings, when } from "../../lib/email-api"

const PAGE = 25
const STATUS_COLOR = { success: "green", failure: "red", pending: "orange" } as const
const STATUS_LABEL = { success: "Sent", failure: "Failed", pending: "Pending" } as const

const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <div className="flex flex-col gap-y-1">
    <Label size="small" weight="plus">
      {label}
    </Label>
    {children}
    {hint && (
      <Text size="xsmall" className="text-ui-fg-subtle">
        {hint}
      </Text>
    )}
  </div>
)

const LifecyclePanel = () => {
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: ["email-settings"], queryFn: getSettings })
  const [draft, setDraft] = useState<LifecycleSettings | null>(null)
  useEffect(() => {
    if (query.data) setDraft(query.data.settings)
  }, [query.data])
  const save = useMutation({
    mutationFn: (patch: Partial<LifecycleSettings>) => saveSettings(patch),
    onSuccess: () => {
      toast.success("Saved")
      queryClient.invalidateQueries({ queryKey: ["email-settings"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  if (!draft) return null
  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Welcome and payment reminder</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Abandoned-cart reminders have their own page. The welcome email goes to new storefront registrations only
          (imported customers get the claim email). A code makes it a promotional email with an unsubscribe link.
        </Text>
      </div>
      <div className="grid grid-cols-1 gap-6 px-6 py-4 md:grid-cols-2">
        <div className="flex items-center gap-x-3">
          <Switch id="welcome-enabled" checked={draft.welcome_enabled} onCheckedChange={(v) => setDraft({ ...draft, welcome_enabled: v })} />
          <Label htmlFor="welcome-enabled" size="small">
            Send a welcome email to new accounts
          </Label>
        </div>
        <Field label="Welcome promotion code (optional)" hint="Must be an active Medusa promotion. Leave empty for none.">
          <Input
            value={draft.welcome_coupon_code ?? ""}
            onChange={(e) => setDraft({ ...draft, welcome_coupon_code: e.target.value })}
            placeholder="none"
          />
        </Field>
        <div className="flex items-center gap-x-3">
          <Switch
            id="cashapp-reminder"
            checked={draft.cashapp_reminder_enabled}
            onCheckedChange={(v) => setDraft({ ...draft, cashapp_reminder_enabled: v })}
          />
          <Label htmlFor="cashapp-reminder" size="small">
            Remind unpaid Cash App orders before they are cancelled
          </Label>
        </div>
        <Field label="Cash App reminder (hours before the cancel)" hint="2 to 72. Sent once per order. Default 24.">
          <Input
            type="number"
            min={2}
            max={72}
            value={draft.cashapp_reminder_hours_before}
            onChange={(e) => setDraft({ ...draft, cashapp_reminder_hours_before: Number(e.target.value) })}
          />
        </Field>
      </div>
      <div className="flex justify-end px-6 py-4">
        <Button
          size="small"
          isLoading={save.isPending}
          onClick={() =>
            save.mutate({
              welcome_enabled: draft.welcome_enabled,
              welcome_coupon_code: draft.welcome_coupon_code ?? null,
              cashapp_reminder_enabled: draft.cashapp_reminder_enabled,
              cashapp_reminder_hours_before: draft.cashapp_reminder_hours_before,
            })
          }
        >
          Save
        </Button>
      </div>
    </Container>
  )
}

const EmailLogPage = () => {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState("all")
  const [offset, setOffset] = useState(0)
  const log = useQuery({
    queryKey: ["email-log", status, offset],
    queryFn: () => getEmailLog({ status: status === "all" ? undefined : status, offset, limit: PAGE }),
    placeholderData: keepPreviousData,
  })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (!log.isFetching && log.data?.emails.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, log.data?.emails.length, log.data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [log.data?.emails.length, log.data?.count, offset, log.isFetching])
  const retry = useMutation({
    mutationFn: (id: string) => retryEmail(id),
    onSuccess: (out) => {
      if (out.status === "sent") toast.success("Sent")
      else if (out.status === "failed") toast.error("Still failing. See the server log for the reason.")
      else toast.info(out.note ?? "Nothing to send")
      queryClient.invalidateQueries({ queryKey: ["email-log"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const count = log.data?.count ?? 0

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <div>
          <Heading level="h1">Email log</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Every email attempt: subject, template, status and the provider's message id. Addresses are masked and message
            text is never shown or kept. Retrying a failed email re-sends it from current data and never repeats one that
            already went out.
          </Text>
        </div>
        <div className="w-44">
          <Select
            value={status}
            onValueChange={(v) => {
              setStatus(v)
              setOffset(0)
            }}
          >
            <Select.Trigger aria-label="Status">
              <Select.Value />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="all">All statuses</Select.Item>
              <Select.Item value="failure">Failed</Select.Item>
              <Select.Item value="success">Sent</Select.Item>
              <Select.Item value="pending">Pending</Select.Item>
            </Select.Content>
          </Select>
        </div>
      </Container>

      {log.error && <Alert variant="error">{(log.error as Error).message}</Alert>}

      <Container className="divide-y p-0">
        {log.isLoading ? (
          <div className="px-6 py-4">
            <Text size="small">Loading...</Text>
          </div>
        ) : !log.data?.emails.length ? (
          <div className="px-6 py-4">
            <Text size="small" className="text-ui-fg-subtle">
              No emails recorded.
            </Text>
          </div>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Time</Table.HeaderCell>
                <Table.HeaderCell>Subject</Table.HeaderCell>
                <Table.HeaderCell>Template</Table.HeaderCell>
                <Table.HeaderCell>To</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell>Provider id</Table.HeaderCell>
                <Table.HeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {log.data.emails.map((e) => (
                <Table.Row key={e.id}>
                  <Table.Cell className="whitespace-nowrap">{when(e.created_at)}</Table.Cell>
                  <Table.Cell className="max-w-[260px] truncate">{e.subject ?? ""}</Table.Cell>
                  <Table.Cell>{e.template ?? ""}</Table.Cell>
                  <Table.Cell>{e.to}</Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={e.superseded ? "grey" : STATUS_COLOR[e.status]}>
                      {e.superseded ? "Retried" : STATUS_LABEL[e.status]}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell className="max-w-[160px] truncate">{e.provider_message_id ?? ""}</Table.Cell>
                  <Table.Cell className="text-right">
                    {e.retryable ? (
                      <Button size="small" variant="secondary" isLoading={retry.isPending && retry.variables === e.id} onClick={() => retry.mutate(e.id)}>
                        Retry
                      </Button>
                    ) : e.status === "failure" && e.retry_note ? (
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {e.retry_note}
                      </Text>
                    ) : null}
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        )}
        <div className="flex items-center justify-between px-6 py-3">
          <Text size="small" className="text-ui-fg-subtle">
            {count ? `${offset + 1} to ${Math.min(offset + PAGE, count)} of ${count}` : ""}
          </Text>
          <div className="flex gap-x-2">
            <Button size="small" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              Previous
            </Button>
            <Button size="small" variant="secondary" disabled={offset + PAGE >= count} onClick={() => setOffset(offset + PAGE)}>
              Next
            </Button>
          </div>
        </div>
      </Container>

      <LifecyclePanel />
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Emails sent",
  icon: Envelope,
  nested: "/promotions",
  rank: 6,
})

export default EmailLogPage
