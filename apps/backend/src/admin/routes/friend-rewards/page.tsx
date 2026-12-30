import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Gift } from "@medusajs/icons"
import { Badge, Button, Container, Heading, Prompt, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState, type FormEvent } from "react"
import { reasonInWords, REFUSAL_REASONS, rewardInWords, stateInWords } from "../../lib/friend-rewards-words"

const fields = [
  ["sender", "Inviter points", 1, 10000],
  ["friend", "Friend points", 0, 10000],
  ["minimum", "First order ($)", 1, 10000],
  ["hold", "Hold (days)", 0, 90],
  ["window", "Signup window (days)", 1, 90],
  ["monthly", "Friends per 30 days", 1, 100],
  ["lifetime", "Friends in total", 1, 1000],
] as const
type Terms = Record<typeof fields[number][0], number> & { enabled: boolean }
type Settings = {
  terms: Terms
  spendable: boolean
  active: boolean
  totals: Record<"joined" | "pending" | "earned" | "points", number>
}
type Claim = {
  id: string
  joined_at: string
  release_at: string | null
  state: string
  reason: string | null
  sender: string
  friend: string
}
const settingsUrl = "/admin/rewards/settings/friends"
const listUrl = "/admin/loyalty/friends"
const key = ["friend-rewards"]
const inputClass = "min-h-11 w-full rounded-md border border-ui-border-strong bg-ui-bg-field px-3 text-ui-fg-base"

async function request<T>(url: string, body?: object): Promise<T> {
  const response = await fetch(url, {
    credentials: "include", cache: "no-store",
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) throw new Error(response.status === 403 ? "You don’t have permission for this action." :
    response.status === 409 ? "This referral is no longer pending." : "Could not complete the request. Check the values and try again.")
  return response.json()
}

function Rules({ data }: { data: Settings }) {
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: (body: Terms) => request(settingsUrl, body),
    onSuccess: () => {
      toast.success("Referral settings saved")
      void client.invalidateQueries({ queryKey: key })
    },
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const terms = { ...data.terms, enabled: form.has("enabled") }
    for (const [field] of fields) {
      terms[field] = Math.round(Number(form.get(field)) * (field === "minimum" ? 100 : 1))
    }
    if (terms.monthly > terms.lifetime) return toast.error("The total limit must cover the 30-day limit.")
    save.mutate(terms)
  }
  return (
    <Container className="p-0">
      <form onSubmit={submit}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-4">
          <Heading level="h2">Program settings</Heading>
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" name="enabled" defaultChecked={data.terms.enabled} className="h-5 w-5" />
            Enable referrals
          </label>
        </div>
        <div className="flex flex-col gap-4 px-6 py-5">
          <Text size="small">Both referrals and Rewards must be on, with a redemption limit above zero. Rewards is {data.spendable ? "ready" : "not ready"}. Turning either program off or setting redemption to zero closes outstanding invitations. Refunds can still reverse credit.</Text>
          <Text size="small" className="text-ui-fg-subtle">The first order minimum applies to items after discounts and credit. Set friend points to 0 for sender only. Confirm legal approval before enabling.</Text>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {fields.map(([field, label, min, max]) => (
              <label key={field} className="flex min-w-0 flex-col gap-2 text-sm font-medium">
                {label}
                <input className={inputClass} type="number" name={field} required min={min} max={max}
                  step={field === "minimum" ? .01 : 1} defaultValue={data.terms[field] / (field === "minimum" ? 100 : 1)} />
              </label>
            ))}
          </div>
          <Text size="small" weight="plus">{rewardInWords(data.terms.sender, data.terms.friend)}</Text>
          <Text size="small">100 points = $1.00 in store credit. Amounts and hold apply at signup. Limits apply when points are released. Affiliate carts are excluded.</Text>
          {save.isError && <p role="alert">{save.error.message}</p>}
          <Button className="min-h-11 self-start" type="submit" isLoading={save.isPending}>Save settings</Button>
        </div>
      </form>
    </Container>
  )
}

function Referrals() {
  const client = useQueryClient()
  const [offset, setOffset] = useState(0)
  const [reference, setReference] = useState("")
  const query = useQuery({
    queryKey: [...key, offset, reference],
    queryFn: () => request<{ rows: Claim[]; more: boolean }>(listUrl + "?offset=" + offset + (reference ? "&reference=" + encodeURIComponent(reference) : "")),
    retry: false,
  })
  const [asking, setAsking] = useState<{ id: string; reason: string } | null>(null)
  const refuse = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => request(listUrl + "/" + id + "/refuse", { reason }),
    onSuccess: () => toast.success("Referral refused"),
    onMutate: () => setAsking(null),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  })
  return (
    <Container className="flex flex-col gap-3">
      <Heading level="h2">Referral history</Heading>
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
        event.preventDefault()
        setReference(String(new FormData(event.currentTarget).get("reference")).trim())
        setOffset(0)
      }} onReset={() => {
        setReference("")
        setOffset(0)
      }}>
        <label className="flex flex-col gap-2 text-sm font-medium">
          Invited customer ID or order ID
          <input className={inputClass} name="reference" maxLength={128} autoComplete="off" />
        </label>
        <Button className="min-h-11" type="submit">Search</Button>
        <Button className="min-h-11" type="reset" variant="secondary">Clear</Button>
      </form>
      {reference && <Text size="small">Results for <code>{reference}</code></Text>}
      {query.isLoading && <Text>Loading referrals...</Text>}
      {query.isError && <p role="alert">{query.error.message}</p>}
      {refuse.isError && <p role="alert">{refuse.error.message}</p>}
      {query.data?.rows.length === 0 && <Text size="small">{reference ? "No matching referral." : "No referrals yet."}</Text>}
      {query.data?.rows.map(row => (
        <div key={row.id} className="flex flex-wrap items-center justify-between gap-4 border-t py-4">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2"><Badge>{row.state}</Badge><code>{row.id.slice(0, 8)}</code></div>
            <Text size="small" weight="plus">{stateInWords(row.state, row.release_at)}</Text>
            <Text size="small">Joined {new Date(row.joined_at).toLocaleDateString()} · {rewardInWords(Number(row.sender), Number(row.friend))}</Text>
            {row.reason && <Text size="small">Reason · {reasonInWords(row.reason)}</Text>}
          </div>
          {["joined", "ordered", "pending"].includes(row.state) && (
            <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
              event.preventDefault()
              setAsking({ id: row.id, reason: String(new FormData(event.currentTarget).get("reason")) })
            }}>
              <select className={inputClass} required defaultValue="" name="reason" aria-label="Reason for refusal">
                <option value="" disabled>Choose a reason</option>
                {REFUSAL_REASONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <Button className="min-h-11" variant="secondary" type="submit" disabled={refuse.isPending}>Review refusal</Button>
            </form>
          )}
        </div>
      ))}
      <Prompt open={!!asking} onOpenChange={open => { if (!open) setAsking(null) }}>
        <Prompt.Content>
          <Prompt.Header>
            <Prompt.Title>Refuse this referral?</Prompt.Title>
            <Prompt.Description>
              No points will be paid for it{asking ? " (reason: " + reasonInWords(asking.reason) + ")" : ""}. This is saved in the activity log and cannot be undone.
            </Prompt.Description>
          </Prompt.Header>
          <Prompt.Footer>
            <Prompt.Cancel>Keep referral</Prompt.Cancel>
            <Prompt.Action onClick={() => asking && refuse.mutate(asking)}>Yes, refuse it</Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
      {query.data && (offset > 0 || query.data.more) && <div className="flex gap-2">
        <Button className="min-h-11" variant="secondary" disabled={!offset} onClick={() => setOffset(offset - 50)}>Previous</Button>
        <Button className="min-h-11" variant="secondary" disabled={!query.data.more} onClick={() => setOffset(offset + 50)}>Next</Button>
      </div>}
    </Container>
  )
}

const FriendRewards = () => {
  const { data, error } = useQuery({ queryKey: [...key, "settings"], queryFn: () => request<Settings>(settingsUrl), retry: false })
  if (error) return <Container role="alert">{error.message}</Container>
  if (!data) return <Container>Loading referral settings...</Container>
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Container className="p-0">
        <div className="flex items-center gap-3 border-b px-6 py-4">
          <Heading>Friend referrals</Heading>
          <Badge color={data.active ? "green" : "grey"}>{data.active ? "On" : "Off"}</Badge>
        </div>
        <div className="grid grid-cols-2 gap-4 px-6 py-5 lg:grid-cols-4">
          {(["joined", "pending", "earned", "points"] as const).map(field => (
            <div key={field}>
              <Text size="small" className="capitalize text-ui-fg-subtle">{field === "points" ? "Points paid out" : field}</Text>
              <Text size="xlarge" weight="plus">{Number(data.totals[field]).toLocaleString()}</Text>
            </div>
          ))}
        </div>
      </Container>
      <Rules data={data} key={JSON.stringify(data.terms)} />
      <Referrals />
    </div>
  )
}

export default FriendRewards

export const config = defineRouteConfig({ label: "Friend referrals", icon: Gift })
