import { defineRouteConfig } from "@medusajs/admin-sdk"
import { isRefusal } from "../../lib/refusal"
import { Badge, Button, Container, Heading, Input, Label, Table, Text, Textarea, toast, usePrompt } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import {
  addComplianceDate,
  type ComplianceDateRow,
  type DateKind,
  type DateStatus,
  getComplianceDates,
  KIND_LABELS,
  updateComplianceDate,
  whenLabel,
} from "../../lib/compliance-api"
import { useStaffMe } from "../../lib/staff-api"

const TONE: Record<DateStatus, "red" | "orange" | "grey" | "green"> = { overdue: "red", due_soon: "orange", upcoming: "grey", done: "green" }
const STATUS_WORDS: Record<DateStatus, string> = { overdue: "Overdue", due_soon: "Due soon", upcoming: "Upcoming", done: "Done" }

type Draft = { kind: DateKind; title: string; due_date: string; notes: string }
const EMPTY: Draft = { kind: "sales_tax_filing", title: "", due_date: "", notes: "" }

const CompliancePage = () => {
  const queryClient = useQueryClient()
  const prompt = usePrompt()
  const me = useStaffMe()
  const canEdit = me.can("admin.write")
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["compliance-dates"], queryFn: getComplianceDates, refetchOnWindowFocus: true })
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["compliance-dates"] }).then(() => queryClient.invalidateQueries({ queryKey: ["today"] }))

  const save = async () => {
    if (!draft.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(draft.due_date)) {
      toast.error("Give it a title and pick a due date.")
      return
    }
    setBusy(true)
    try {
      if (editing) await updateComplianceDate(editing, { ...draft, notes: draft.notes })
      else await addComplianceDate({ ...draft, notes: draft.notes || undefined })
      toast.success(editing ? "Deadline updated" : "Deadline added")
      setDraft(EMPTY)
      setEditing(null)
      await refresh()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const setDone = async (row: ComplianceDateRow, done: boolean) => {
    if (done) {
      const ok = await prompt({
        title: "Mark this deadline done?",
        description: `${row.title} (${row.due_date}) will stop appearing in reminders. You can reopen it later.`,
        confirmText: "Mark done",
        cancelText: "Cancel",
      })
      if (!ok) return
    }
    try {
      await updateComplianceDate(row.id, { done })
      await refresh()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <Heading level="h1">Deadlines</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Sales tax filings and licence dates. Overdue and due-soon ones show on Today and in a Monday email to the staff alert addresses. Add the
          dates yourself: the store does not know your tax calendar or licence terms. Do not type licence numbers or tax amounts here.
          Up to 500 unfinished deadlines and the 500 most recently completed are shown. Marking a deadline done frees space for another.
        </Text>
      </Container>

      {canEdit && (
        <Container className="flex flex-col gap-y-3 px-6 py-4">
          <Heading level="h2">{editing ? "Change a deadline" : "Add a deadline"}</Heading>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="flex flex-col gap-y-1">
              <Label htmlFor="cd-kind">Type</Label>
              <select id="cd-kind" className="bg-ui-bg-field border-ui-border-base txt-compact-small min-h-8 rounded-md border px-2" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as DateKind })}>
                {(Object.keys(KIND_LABELS) as DateKind[]).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-y-1">
              <Label htmlFor="cd-title">Title</Label>
              <Input id="cd-title" value={draft.title} maxLength={120} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label htmlFor="cd-due">Due date</Label>
              <Input id="cd-due" type="date" value={draft.due_date} onChange={(e) => setDraft({ ...draft, due_date: e.target.value })} />
            </div>
          </div>
          <div className="flex flex-col gap-y-1">
            <Label htmlFor="cd-notes">Note (optional)</Label>
            <Textarea id="cd-notes" rows={2} maxLength={1000} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
          </div>
          <div className="flex gap-x-2">
            <Button size="small" onClick={save} isLoading={busy}>{editing ? "Save changes" : "Add deadline"}</Button>
            {editing && <Button size="small" variant="secondary" onClick={() => { setEditing(null); setDraft(EMPTY) }}>Cancel</Button>}
          </div>
        </Container>
      )}

      <Container className="p-0">
        {isLoading ? (
          <Text className="px-6 py-4 text-ui-fg-subtle">Loading deadlines...</Text>
        ) : error ? (
          <div className="flex flex-col gap-y-2 px-6 py-4">
            <Text className="text-ui-fg-error">Could not load the deadlines. {(error as Error).message}</Text>
            {!isRefusal(error) && <div><Button size="small" variant="secondary" onClick={() => refetch()}>Try again</Button></div>}
          </div>
        ) : !data || data.dates.length === 0 ? (
          <Text className="px-6 py-4 text-ui-fg-subtle">No deadlines yet. Add your next sales tax filing and licence dates above.</Text>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>Status</Table.HeaderCell>
                  <Table.HeaderCell>Deadline</Table.HeaderCell>
                  <Table.HeaderCell>Due</Table.HeaderCell>
                  <Table.HeaderCell>Note</Table.HeaderCell>
                  <Table.HeaderCell />
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {data.dates.map((r) => (
                  <Table.Row key={r.id}>
                    <Table.Cell><Badge color={TONE[r.status]} size="2xsmall">{STATUS_WORDS[r.status]}</Badge></Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col"><span>{r.title}</span><span className="txt-compact-xsmall text-ui-fg-subtle">{KIND_LABELS[r.kind]}</span></div>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col"><span className="tabular-nums">{r.due_date}</span>{!r.done && <span className="txt-compact-xsmall text-ui-fg-subtle">{whenLabel(r.days_until)}</span>}</div>
                    </Table.Cell>
                    <Table.Cell className="max-w-[24rem] whitespace-normal">{r.notes ?? ""}</Table.Cell>
                    <Table.Cell>
                      {canEdit && (
                        <div className="flex justify-end gap-x-2">
                          <Button size="small" variant="secondary" onClick={() => { setEditing(r.id); setDraft({ kind: r.kind, title: r.title, due_date: r.due_date, notes: r.notes ?? "" }); window.scrollTo({ top: 0 }) }}>Change</Button>
                          <Button size="small" variant="secondary" onClick={() => setDone(r, !r.done)}>{r.done ? "Reopen" : "Mark done"}</Button>
                        </div>
                      )}
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        )}
      </Container>
    </div>
  )
}

// No label: reached from Today, the Insights landing page and the page finder.
export const config = defineRouteConfig({})

export default CompliancePage
