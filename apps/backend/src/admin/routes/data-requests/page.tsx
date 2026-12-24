import { defineRouteConfig } from "@medusajs/admin-sdk"
import { DocumentText } from "@medusajs/icons"
import { Alert, Button, Container, Heading, Input, Label, Table, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { useStaffMe } from "../../lib/staff-api"

type Settings = { export_enabled: boolean; deletion_enabled: boolean; staff_notes_included: boolean }
type Preview = { customer_id: string; counts: Record<string, number>; blockers: string[]; preview_token: string; expires_in_seconds: number; settings: Settings }

async function request(body?: Record<string, unknown>) {
  const response = await fetch("/admin/data-requests", {
    credentials: "include",
    method: body ? "POST" : "GET",
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    throw new Error(result.message ?? "Data request unavailable. Try again.")
  }
  return response
}

const DataRequestsPage = () => {
  const staff = useStaffMe()
  const settingsQuery = useQuery({ queryKey: ["data-request-settings"], queryFn: async () => (await (await request()).json()) as { settings: Settings } })
  const [selector, setSelector] = useState("")
  const [reference, setReference] = useState("")
  const [confirmation, setConfirmation] = useState("")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [expiresAt, setExpiresAt] = useState(0)
  const [expired, setExpired] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  useEffect(() => {
    if (!expiresAt) return
    setExpired(false)
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expiresAt])
  const settings = settingsQuery.data?.settings
  const canUse = !!staff.data && ["owner", "manager"].includes(staff.data.role ?? "")
  const verified = /^[A-Za-z0-9_-]{8,80}$/.test(reference)

  const run = async (action: "preview" | "export" | "delete", format?: "json" | "csv") => {
    setBusy(format ?? action)
    setError(null)
    setMessage(null)
    try {
      const value = selector.trim()
      const response = await request({
        ...(action === "preview" ? value.includes("@") ? { email: value } : { customer_id: value } : { customer_id: preview?.customer_id }),
        action, format, verification_reference: reference, ...(action === "delete" ? { preview_token: preview?.preview_token } : {}),
      })
      if (action === "preview") {
        const result: Preview = await response.json()
        setPreview(result)
        setExpiresAt(Date.now() + result.expires_in_seconds * 1000)
        setConfirmation("")
      } else if (action === "export") {
        const url = URL.createObjectURL(await response.blob())
        const link = document.createElement("a")
        link.href = url
        link.download = `customer-data.${format}`
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        setMessage("Export downloaded. Deliver it through the approved secure channel and remove your local copy after delivery.")
      } else {
        setPreview(null)
        setSelector("")
        setReference("")
        setConfirmation("")
        setMessage("Anonymisation completed and recorded in the activity log. Financial rows and ledger amounts were preserved.")
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Data request unavailable. Run a fresh dry run before retrying.")
      if (action === "delete") setPreview(null)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div id="data-requests-surface" className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <Heading level="h1">Data requests</Heading>
        <Text size="small" className="text-ui-fg-subtle">Inventory, export and anonymise a customer's store records. Owner and manager access only. Every request is recorded in the activity log.</Text>
      </Container>
      {(settingsQuery.isLoading || staff.isLoading) && <Text role="status">Loading permissions and policy...</Text>}
      {settingsQuery.error && <Alert variant="error">Could not load data request policy.</Alert>}
      {staff.data && !canUse && <Alert variant="error">Owner or manager access is required.</Alert>}
      {settings && (!settings.export_enabled || !settings.deletion_enabled) && <Alert variant="warning">{!settings.export_enabled ? "Export is off pending the owner's requester verification policy. " : ""}{!settings.deletion_enabled ? "Deletion is off pending retention and requester verification decisions. Dry runs are available." : ""}</Alert>}
      <Container className="flex flex-col gap-y-4 px-6 py-4">
        <Heading level="h2">1. Locate the customer's records</Heading>
        <div className="flex flex-col gap-y-2">
          <Label htmlFor="data-customer">Customer id or verified email</Label>
          <Input id="data-customer" autoComplete="off" value={selector} disabled={!!busy} placeholder="cus_... or requester@example.com" onChange={(event) => { setSelector(event.target.value); setPreview(null); setConfirmation("") }} />
          <Text size="small" className="text-ui-fg-subtle">An email must match exactly one account. An id or email alone is not proof of the requester's identity. Follow the approved verification process before releasing or deleting data.</Text>
        </div>
        <Button className="min-h-11 self-start" disabled={!selector.trim() || !canUse || !!busy} isLoading={busy === "preview"} onClick={() => run("preview")}>Run dry run</Button>
      </Container>
      <div aria-live="polite" className="flex flex-col gap-y-3">
        {error && <Alert variant="error">{error}</Alert>}
        {message && <Alert variant="success">{message}</Alert>}
      </div>
      {preview && <>
        <Container className="px-6 py-4">
          <Heading level="h2">Dry-run inventory</Heading>
          <Text size="small" className="text-ui-fg-subtle">Customer {preview.customer_id}. Counts include retained financial history and soft-deleted records. Dry runs do not change customer data. This preview expires after 15 minutes.</Text>
          <Table>
            <Table.Header><Table.Row><Table.HeaderCell>Data group</Table.HeaderCell><Table.HeaderCell>Records</Table.HeaderCell></Table.Row></Table.Header>
            <Table.Body>{Object.entries(preview.counts).map(([section, count]) => <Table.Row key={section}><Table.Cell className="break-words">{section.replaceAll("_", " ")}</Table.Cell><Table.Cell>{count}</Table.Cell></Table.Row>)}</Table.Body>
          </Table>
        </Container>
        {!!preview.blockers.length && <Alert variant="warning"><Text weight="plus">Resolve before deletion</Text><ul className="list-disc pl-5">{preview.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul></Alert>}
        {expired && <Alert variant="warning">This dry run expired. Run it again before deletion.</Alert>}
        <Container className="flex flex-col gap-y-4 px-6 py-4">
          <Heading level="h2">2. Record verification and respond</Heading>
          <div className="flex flex-col gap-y-2"><Label htmlFor="data-verification">Approved verification case reference</Label><Input id="data-verification" autoComplete="off" value={reference} disabled={!!busy} onChange={(event) => setReference(event.target.value)} /><Text size="small" className="text-ui-fg-subtle">Use 8 to 80 letters, digits, underscores or hyphens. Do not enter a name, email, identity document or other personal information. Only a digest is logged.</Text></div>
          <Text size="small" className="text-ui-fg-subtle">Exports exclude staff notes and internal moderation notes pending counsel approval, passwords, credentials and provider secrets. Unlinked anonymous statistics are excluded. External providers, offline archives and manually copied testimonials need a separate response.</Text>
          <div className="flex flex-wrap gap-2"><Button className="min-h-11" variant="secondary" disabled={!verified || !settings?.export_enabled || !!busy} isLoading={busy === "json"} onClick={() => run("export", "json")}>Download JSON</Button><Button className="min-h-11" variant="secondary" disabled={!verified || !settings?.export_enabled || !!busy} isLoading={busy === "csv"} onClick={() => run("export", "csv")}>Download CSV</Button></div>
        </Container>
        <Container className="flex flex-col gap-y-4 px-6 py-4">
          <Heading level="h2">3. Delete or anonymise</Heading>
          <Text size="small" className="text-ui-fg-subtle">Eligible requests remove personal profile fields, saved addresses, tracking events, linked sign-in identities, preferences, abandoned reminder records, reviews and mutable notes. Delivery receipts, order addresses, fulfillment records and completed-cart addresses block deletion until an approved retention or archive policy is implemented. Orders keep totals and dates. Ledgers remain intact under anonymised accounts. A hashed suppression prevents future store emails. This action cannot be undone.</Text>
          <div className="flex flex-col gap-y-2"><Label htmlFor="data-confirm">Type DELETE to confirm</Label><Input id="data-confirm" autoComplete="off" value={confirmation} disabled={!!busy} onChange={(event) => setConfirmation(event.target.value)} /></div>
          <Button className="min-h-11 self-start" variant="danger" disabled={!verified || !settings?.deletion_enabled || !!preview.blockers.length || expired || confirmation !== "DELETE" || !!busy} isLoading={busy === "delete"} onClick={() => run("delete")}>Delete personal data</Button>
        </Container>
      </>}
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Data requests",
  icon: DocumentText,
  nested: "/orders",
  rank: 4,
})
export default DataRequestsPage
