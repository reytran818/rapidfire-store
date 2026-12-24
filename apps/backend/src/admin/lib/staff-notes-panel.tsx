import { Alert, Badge, Button, Container, Heading, Switch, Text, Textarea, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { type StaffFlag, type StaffNote, staffRequest, useStaffMe, when } from "./staff-api"

// Shared by the order and customer widgets: staff-only notes (newest first, append only) and flags. Everything
// here is staff-only; it is never shown to customers and is not stored in order or customer metadata.

import { ProposalForm } from "./staff-proposals"

type FlagDef = { flag: string; label: string; hint?: string }

export const StaffNotesPanel = ({
  targetType,
  targetId,
  title,
  flags,
  allowFollowUp,
  currency,
}: {
  targetType: "order" | "customer"
  currency?: string
  targetId: string
  title: string
  flags: FlagDef[]
  /** Order only: the canceled-order follow-up flag with a reason box. */
  allowFollowUp?: boolean
}) => {
  const queryClient = useQueryClient()
  const me = useStaffMe()
  const [text, setText] = useState("")
  const [reason, setReason] = useState("")
  const canWrite = me.can("orders.notes")
  const notesKey = ["staff-notes", targetType, targetId]
  const flagsKey = ["staff-flags", targetType, targetId]
  const notes = useQuery({ queryKey: notesKey, queryFn: () => staffRequest<{ notes: StaffNote[] }>(`/notes?target_type=${targetType}&target_id=${targetId}`) })
  const flagState = useQuery({ queryKey: flagsKey, queryFn: () => staffRequest<{ flags: StaffFlag[] }>(`/flags?target_type=${targetType}&target_id=${targetId}`) })

  const addNote = useMutation({
    mutationFn: () => staffRequest("/notes", { method: "POST", body: JSON.stringify({ target_type: targetType, target_id: targetId, body: text }) }),
    onSuccess: () => {
      setText("")
      toast.success("Note added")
      void queryClient.invalidateQueries({ queryKey: notesKey })
    },
    onError: (e) => toast.error((e as Error).message),
  })
  const setFlag = useMutation({
    mutationFn: (input: { flag: string; action: "set" | "clear" | "resolve"; reason?: string }) =>
      staffRequest("/flags", {
        method: "POST",
        body: JSON.stringify({ action: input.action, target_type: targetType, target_id: targetId, flag: input.flag, reason: input.reason || undefined }),
      }),
    onSuccess: () => {
      setReason("")
      void queryClient.invalidateQueries({ queryKey: flagsKey })
      void queryClient.invalidateQueries({ queryKey: ["staff-follow-ups"] })
    },
    onError: (e) => toast.error((e as Error).message),
  })

  const active = new Map((flagState.data?.flags ?? []).map((f) => [f.flag, f]))
  const followUp = active.get("rep_follow_up")

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">{title}</Heading>
        <Badge size="2xsmall" color="grey">
          Staff only
        </Badge>
      </div>

      <div className="flex flex-col gap-y-3 px-6 py-4">
        {flagState.isError && <Alert variant="error">{(flagState.error as Error).message}</Alert>}
        {flags.map((def) => {
          const on = active.has(def.flag)
          return (
            <div key={def.flag} className="flex items-start justify-between gap-x-3">
              <div>
                <Text size="small" weight="plus">{def.label}</Text>
                {def.hint && (
                  <Text size="xsmall" className="text-ui-fg-subtle">
                    {def.hint}
                  </Text>
                )}
              </div>
              <Switch
                aria-label={def.label}
                checked={on}
                disabled={!canWrite || setFlag.isPending}
                onCheckedChange={(checked) => setFlag.mutate({ flag: def.flag, action: checked ? "set" : "clear" })}
              />
            </div>
          )
        })}
        {allowFollowUp && (
          <div className="flex flex-col gap-y-2">
            <div className="flex items-start justify-between gap-x-3">
              <div>
                <Text size="small" weight="plus">Needs a rep follow-up</Text>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  For canceled orders where a person should contact the customer.
                </Text>
              </div>
              {followUp ? (
                <Badge size="2xsmall" color={followUp.resolved_at ? "green" : "orange"}>
                  {followUp.resolved_at ? "Followed up" : "Open"}
                </Badge>
              ) : null}
            </div>
            {!followUp && (
              <div className="flex gap-x-2">
                <input
                  className="bg-ui-bg-field text-ui-fg-base shadow-borders-base h-8 flex-1 rounded-md px-2 text-sm"
                  aria-label="Why a follow-up is needed"
                  placeholder="Why? (optional)"
                  maxLength={300}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                <Button size="small" variant="secondary" disabled={!canWrite || setFlag.isPending} onClick={() => setFlag.mutate({ flag: "rep_follow_up", action: "set", reason })}>
                  Flag
                </Button>
              </div>
            )}
            {followUp && !followUp.resolved_at && (
              <div className="flex items-center justify-between gap-x-2">
                <Text size="small" className="text-ui-fg-subtle">{followUp.reason ?? "No reason given"}</Text>
                <Button size="small" variant="secondary" disabled={!canWrite || setFlag.isPending} onClick={() => setFlag.mutate({ flag: "rep_follow_up", action: "resolve" })}>
                  Mark followed up
                </Button>
              </div>
            )}
            {followUp && (
              <Button size="small" variant="transparent" className="self-start" disabled={!canWrite || setFlag.isPending} onClick={() => setFlag.mutate({ flag: "rep_follow_up", action: "clear" })}>
                Remove flag
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-y-2 px-6 py-4">
        <Textarea
          rows={3}
          maxLength={2000}
          aria-label="New staff note"
          placeholder="Write a note for staff. Customers never see it."
          value={text}
          disabled={!canWrite}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex items-center justify-between">
          <Text size="xsmall" className="text-ui-fg-subtle">
            {canWrite ? "Notes cannot be edited or deleted. Add a new note to correct one." : "Your role can read notes but not add them."}
          </Text>
          <Button size="small" disabled={!canWrite || !text.trim() || addNote.isPending} isLoading={addNote.isPending} onClick={() => addNote.mutate()}>
            Add note
          </Button>
        </div>
      </div>

      <div className="px-6 py-4"><ProposalForm targetType={targetType} targetId={targetId} currency={currency} /></div>

      <div className="flex flex-col px-6 py-2">
        {notes.isLoading ? (
          <Text size="small" className="py-2 text-ui-fg-subtle">Loading notes...</Text>
        ) : notes.isError ? (
          <Alert variant="error" className="my-2">{(notes.error as Error).message}</Alert>
        ) : notes.data && notes.data.notes.length === 0 ? (
          <Text size="small" className="py-2 text-ui-fg-subtle">No notes yet.</Text>
        ) : (
          notes.data?.notes.map((n) => (
            <div key={n.id} className="border-b py-3 last:border-b-0">
              <Text size="xsmall" className="text-ui-fg-subtle">
                {n.author} - {when(n.created_at)}
                {n.kind === "bulk" ? " - bulk" : ""}
                {n.status ? ` - proposal ${n.status}` : ""}
              </Text>
              <Text size="small" className="whitespace-pre-wrap break-words">
                {n.body}
              </Text>
            </div>
          ))
        )}
      </div>
    </Container>
  )
}
