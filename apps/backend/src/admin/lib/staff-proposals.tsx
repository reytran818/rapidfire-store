import { Alert, Badge, Button, Container, Heading, Input, Label, Text, Textarea, toast, usePrompt } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { staffRequest, useStaffMe, when } from "./staff-api"
import type { ProposalData } from "../../lib/staff/proposals"

type ProposalRow = { id: string; target_type: "order" | "customer"; target_id: string; status: string; body: string; proposal: ProposalData | null; created_at: string }

export function ProposalForm({ targetType, targetId, currency }: { targetType: "order" | "customer"; targetId: string; currency?: string }) {
  const me = useStaffMe()
  const cache = useQueryClient()
  const [type, setType] = useState("owner_follow_up")
  const [reason, setReason] = useState("")
  const [cents, setCents] = useState("")
  const money = type === "refund" || type === "credit"
  const canWrite = me.data?.permissions.includes("orders.notes") ?? false
  const add = useMutation({
    mutationFn: () => staffRequest("/notes", { method: "POST", body: JSON.stringify({ kind: "proposal", target_type: targetType, target_id: targetId, proposal: { type, reason, ...(money ? { amount_cents: Number(cents), currency_code: currency } : {}) } }) }),
    onSuccess: () => {
      setReason("")
      setCents("")
      toast.success("Proposal queued for owner review")
      void cache.invalidateQueries({ queryKey: ["staff-proposals"] })
      void cache.invalidateQueries({ queryKey: ["staff-notes", targetType, targetId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  if (!canWrite) return null
  const validAmount = !money || (!!currency && /^\d+$/.test(cents) && Number.isSafeInteger(Number(cents)) && Number(cents) > 0)
  return (
    <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); if (reason.trim() && validAmount) add.mutate() }}>
      <Heading level="h3">Ask the owner</Heading>
      <Text size="small">A proposal is a draft only. It never refunds money, adds credit or sends an email.</Text>
      <Label htmlFor={`proposal-type-${targetId}`}>Request</Label>
      <select id={`proposal-type-${targetId}`} className="bg-ui-bg-field border rounded p-2" value={type} onChange={e => setType(e.target.value)}>
        <option value="owner_follow_up">Owner follow-up</option>
        {targetType === "customer" && <option value="claim_resend">Claim email resend</option>}
        {targetType === "order" && currency && <><option value="refund">Refund draft</option><option value="credit">Credit draft</option></>}
      </select>
      {money && <><Label htmlFor={`proposal-amount-${targetId}`}>Proposed amount in cents ({currency?.toUpperCase()})</Label><Input id={`proposal-amount-${targetId}`} inputMode="numeric" value={cents} onChange={e => setCents(e.target.value)} placeholder="1234 = 12.34" /></>}
      <Label htmlFor={`proposal-reason-${targetId}`}>Reason for owner review</Label>
      <Textarea id={`proposal-reason-${targetId}`} maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} />
      <Button type="submit" variant="secondary" disabled={!reason.trim() || !validAmount || add.isPending} isLoading={add.isPending}>Queue proposal</Button>
    </form>
  )
}

export function FounderQueue() {
  const cache = useQueryClient()
  const me = useStaffMe()
  const prompt = usePrompt()
  const [offset, setOffset] = useState(0)
  const [open, setOpen] = useState(true)
  const limit = 20
  const query = useQuery({ queryKey: ["staff-proposals", open, offset], queryFn: () => staffRequest<{ notes: ProposalRow[]; count: number }>(`/notes?kind=proposal&open=${open ? 1 : 0}&limit=${limit}&offset=${offset}`) })
  const close = useMutation({
    mutationFn: (id: string) => staffRequest("/notes", { method: "POST", body: JSON.stringify({ action: "close_proposal", id }) }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["staff-proposals"] })
      void cache.invalidateQueries({ queryKey: ["staff-notes"] })
      toast.success("Proposal closed. No money or email action was taken.")
    },
    onError: (e: Error) => toast.error(e.message),
  })
  return (
    <Container className="flex flex-col gap-3 px-6 py-4">
      <Heading level="h2">Waiting on the owner</Heading>
      <Text size="small">Refund, credit, claim resend and follow-up drafts. Closing a draft records review only; carry out any approved action separately.</Text>
      <Button variant="secondary" className="self-start" onClick={() => { setOpen(!open); setOffset(0) }}>{open ? "Show open and closed" : "Show open only"}</Button>
      {query.isLoading ? <Text>Loading proposals...</Text> : query.isError ? <Alert variant="error">{(query.error as Error).message}<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button></Alert> : <>
        <Text size="small">{query.data?.count ?? 0} {open ? "open proposals" : "proposals"}</Text>
        {!query.data?.notes.length && <Text>No proposals on this page.</Text>}
        {query.data?.notes.map(n => <div key={n.id} className="border-t py-3 flex flex-col gap-2">
          <div className="flex flex-wrap gap-2"><Link className="text-ui-fg-interactive" to={`/${n.target_type === "order" ? "orders" : "customers"}/${n.target_id}`}>{n.target_id}</Link><Badge color={n.status === "open" ? "orange" : "grey"}>{n.status}</Badge><Text size="small">{when(n.created_at)}</Text></div>
          <Text className="whitespace-pre-wrap break-words">{n.body}</Text>
          {n.status === "open" && me.data?.permissions.includes("staff.manage") && <Button className="self-start" variant="secondary" disabled={close.isPending} onClick={async () => {
            if (await prompt({ title: "Close this proposal?", description: "This removes the draft from the waiting list. It does not approve or execute a refund, credit or email.", confirmText: "Close proposal", cancelText: "Keep open" })) close.mutate(n.id)
          }}>Close after review</Button>}
        </div>)}
        <div className="flex gap-2"><Button variant="secondary" disabled={offset === 0 || query.isFetching} onClick={() => setOffset(Math.max(0, offset - limit))}>Previous</Button><Button variant="secondary" disabled={query.isFetching || offset + limit >= (query.data?.count ?? 0)} onClick={() => setOffset(offset + limit)}>Next</Button></div>
      </>}
    </Container>
  )
}
