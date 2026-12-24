import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Alert, Badge, Button, Container, Heading, Input, Select, Switch, Table, Text } from "@medusajs/ui"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { type AuditEntry, staffRequest, useStaffMe, when, type AuditResponse } from "../../lib/staff-api"

const PAGE = 25
const OUTCOME_COLOR = { ok: "green", failed: "orange", denied: "red", aborted: "purple" } as const

type Filters = { action: string; outcome: string; target_id: string; from: string; to: string; money: boolean; actor_id: string }
const EMPTY: Filters = { action: "", outcome: "", target_id: "", from: "", to: "", money: false, actor_id: "" }

function queryString(f: Filters, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams(extra)
  if (f.action.trim()) p.set("action", f.action.trim())
  if (f.outcome) p.set("outcome", f.outcome)
  if (f.target_id.trim()) p.set("target_id", f.target_id.trim())
  if (f.actor_id.trim()) p.set("actor_id", f.actor_id.trim())
  if (f.from) p.set("from", new Date(`${f.from}T00:00:00`).toISOString())
  if (f.to) p.set("to", new Date(`${f.to}T23:59:59`).toISOString())
  if (f.money) p.set("money", "1")
  return p.toString()
}

const Row = ({ entry }: { entry: AuditEntry }) => (
  <Table.Row>
    <Table.Cell className="whitespace-nowrap text-ui-fg-subtle">{when(entry.created_at)}</Table.Cell>
    <Table.Cell className="max-w-[200px] truncate" title={entry.actor}>
      {entry.actor}
    </Table.Cell>
    <Table.Cell>{entry.actor_role ?? "-"}</Table.Cell>
    <Table.Cell className="font-mono text-xs">{entry.action}</Table.Cell>
    <Table.Cell>
      <Badge size="2xsmall" color={OUTCOME_COLOR[entry.outcome] ?? "grey"}>
        {entry.outcome}
      </Badge>
    </Table.Cell>
    <Table.Cell className="max-w-[180px] truncate font-mono text-xs" title={entry.target_id ?? ""}>
      {entry.target_id ?? "-"}
    </Table.Cell>
    <Table.Cell className="max-w-[320px]">{entry.summary ?? "-"}</Table.Cell>
    <Table.Cell className="text-right tabular-nums">{entry.amount === null ? "" : `$${entry.amount.toFixed(2)}`}</Table.Cell>
  </Table.Row>
)

const ActivityPage = () => {
  const [draft, setDraft] = useState<Filters>(EMPTY)
  const [filters, setFilters] = useState<Filters>(EMPTY)
  const [page, setPage] = useState(0)
  const me = useStaffMe()
  const { data, isLoading, isError, error, isFetching } = useQuery({
    queryKey: ["staff-audit", filters, page],
    queryFn: () => staffRequest<AuditResponse>(`/audit?${queryString(filters, { limit: String(PAGE), offset: String(page * PAGE) })}`),
    placeholderData: keepPreviousData,
  })
  const pages = data ? Math.max(1, Math.ceil(data.count / PAGE)) : 1

  const apply = () => {
    setPage(0)
    setFilters(draft)
  }

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="flex flex-col gap-y-4 px-6 py-4">
        <div>
          <Heading level="h1">Activity</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Who changed what, and when. Every change staff make in the admin is written here and cannot be edited or deleted. Customer details and
            note text are never copied into this log.
          </Text>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-y-1">
            <Text size="small" weight="plus">What (search)</Text>
            <Input size="small" placeholder="e.g. mark_paid, orders" value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })} />
          </label>
          <label className="flex flex-col gap-y-1">
            <Text size="small" weight="plus">Staff user id</Text>
            <Input size="small" placeholder="user_..." value={draft.actor_id} onChange={(e) => setDraft({ ...draft, actor_id: e.target.value })} />
          </label>
          <label className="flex flex-col gap-y-1">
            <Text size="small" weight="plus">Order, payment or other id</Text>
            <Input size="small" placeholder="order_..." value={draft.target_id} onChange={(e) => setDraft({ ...draft, target_id: e.target.value })} />
          </label>
          <div className="flex flex-col gap-y-1">
            <Text size="small" weight="plus">Result</Text>
            <Select size="small" value={draft.outcome || "all"} onValueChange={(v) => setDraft({ ...draft, outcome: v === "all" ? "" : v })}>
              <Select.Trigger>
                <Select.Value placeholder="All" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">All</Select.Item>
                <Select.Item value="ok">Done</Select.Item>
                <Select.Item value="failed">Failed</Select.Item>
                <Select.Item value="denied">Refused (no permission)</Select.Item>
                <Select.Item value="aborted">Connection dropped (may have gone through)</Select.Item>
              </Select.Content>
            </Select>
          </div>
          <label className="flex flex-col gap-y-1">
            <Text size="small" weight="plus">From</Text>
            <Input size="small" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          </label>
          <label className="flex flex-col gap-y-1">
            <Text size="small" weight="plus">To</Text>
            <Input size="small" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </label>
          <div className="flex items-end gap-x-2 pb-1">
            <Switch id="money-only" checked={draft.money} onCheckedChange={(v) => setDraft({ ...draft, money: v })} />
            <label htmlFor="money-only">
              <Text size="small">Money actions only</Text>
            </label>
          </div>
          <div className="flex items-end gap-x-2">
            <Button size="small" onClick={apply}>
              Apply filters
            </Button>
            <Button
              size="small"
              variant="secondary"
              onClick={() => {
                setDraft(EMPTY)
                setFilters(EMPTY)
                setPage(0)
              }}
            >
              Clear
            </Button>
            {me.can("audit.export") ? (
              <Button size="small" variant="secondary" asChild>
                <a href={`/admin/staff/audit/export.csv?${queryString(filters)}`} download>
                  Export CSV
                </a>
              </Button>
            ) : (
              <Button size="small" variant="secondary" disabled title="Only an owner can export the log">
                Export CSV
              </Button>
            )}
          </div>
        </div>
      </Container>
      <Container className="p-0">
        {isError ? (
          <div className="p-6">
            <Alert variant="error">{(error as Error).message}</Alert>
          </div>
        ) : isLoading ? (
          <Text className="p-6 text-ui-fg-subtle">Loading...</Text>
        ) : data && data.entries.length === 0 ? (
          <Text className="p-6 text-ui-fg-subtle">Nothing matches these filters.</Text>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>When</Table.HeaderCell>
                    <Table.HeaderCell>Who</Table.HeaderCell>
                    <Table.HeaderCell>Role</Table.HeaderCell>
                    <Table.HeaderCell>Action</Table.HeaderCell>
                    <Table.HeaderCell>Result</Table.HeaderCell>
                    <Table.HeaderCell>Record</Table.HeaderCell>
                    <Table.HeaderCell>What changed</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">Amount</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data?.entries.map((e) => <Row key={e.id} entry={e} />)}
                </Table.Body>
              </Table>
            </div>
            <div className="flex items-center justify-between border-t px-6 py-3">
              <Text size="small" className="text-ui-fg-subtle">
                {data?.count ?? 0} entries{isFetching ? " (updating...)" : ""}. Page {page + 1} of {pages}
              </Text>
              <div className="flex gap-x-2">
                <Button size="small" variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <Button size="small" variant="secondary" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </Container>
    </div>
  )
}

// No label: this page is reached from the Insights/Team landing page, Today and the page finder (the URL is unchanged).
export const config = defineRouteConfig({})

export default ActivityPage
