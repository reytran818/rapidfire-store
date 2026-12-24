import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Alert, Badge, Container, Heading, Switch, Table, Text } from "@medusajs/ui"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { VisitorDrawer } from "./components/visitor-drawer"
import { listVisitors, shortId, when } from "./visitors-api"
import { AnalyticsDashboard } from "./components/analytics/analytics-dashboard"

const Section = ({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) => (
  <Container className="flex flex-col gap-y-3 px-6 py-4">
    <div>
      <Heading level="h2">{title}</Heading>
      {note && (
        <Text size="small" className="text-ui-fg-subtle">
          {note}
        </Text>
      )}
    </div>
    {children}
  </Container>
)

const Empty = () => (
  <Text size="small" className="text-ui-fg-subtle">
    Nothing yet.
  </Text>
)

const PAGE = 15
const VisitorRecords = () => {
  const [offset, setOffset] = useState(0)
  const [linkedOnly, setLinkedOnly] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const list = useQuery({
    queryKey: ["visitor-list", offset, linkedOnly],
    queryFn: () => listVisitors({ offset, limit: PAGE, linked: linkedOnly }),
    placeholderData: keepPreviousData,
  })
  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (!list.isFetching && list.data?.visitors.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, list.data?.visitors.length, list.data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [list.data?.visitors.length, list.data?.count, offset, list.isFetching])
  return (
    <div className="flex flex-col gap-4">
      {list.error && <Alert variant="error">Could not load visitor records.</Alert>}
      {list.isFetching && <Text role="status">Loading visitor records...</Text>}
      <Section
        title="Recent visitors"
        note="Select a row for the timeline. A customer shows once they sign in on that browser."
      >
        <div className="flex items-center gap-2">
          <Switch
            id="linked-only"
            checked={linkedOnly}
            onCheckedChange={(v) => {
              setLinkedOnly(v)
              setOffset(0)
            }}
          />
          <label htmlFor="linked-only" className="text-ui-fg-base text-sm">
            Signed-in visitors only
          </label>
        </div>
        {list.data && list.data.visitors.length === 0 ? (
          <Empty />
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Visitor</Table.HeaderCell>
                <Table.HeaderCell>Last seen</Table.HeaderCell>
                <Table.HeaderCell>Device</Table.HeaderCell>
                <Table.HeaderCell>Place</Table.HeaderCell>
                <Table.HeaderCell>Source</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Events</Table.HeaderCell>
                <Table.HeaderCell>Customer</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {list.data?.visitors.map((v) => (
                <Table.Row key={v.id} className="cursor-pointer" onClick={() => setSelected(v.id)}>
                  <Table.Cell>
                    <button
                      type="button"
                      className="text-ui-fg-base underline"
                      onClick={(e) => {
                        e.stopPropagation()
                        setSelected(v.id)
                      }}
                    >
                      {shortId(v.id)}
                    </button>
                  </Table.Cell>
                  <Table.Cell>{when(v.last_seen_at)}</Table.Cell>
                  <Table.Cell>{[v.device_type, v.browser].filter(Boolean).join(" · ") || "-"}</Table.Cell>
                  <Table.Cell>{[v.city, v.country].filter(Boolean).join(", ") || "-"}</Table.Cell>
                  <Table.Cell>{v.first_utm_source ?? v.first_referrer ?? "direct"}</Table.Cell>
                  <Table.Cell className="text-right tabular-nums">{v.event_count}</Table.Cell>
                  <Table.Cell>
                    {v.customer_id ? (
                      <Badge size="2xsmall" color="blue">
                        {v.customer_id}
                      </Badge>
                    ) : (
                      "-"
                    )}
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        )}
        <Table.Pagination
          count={list.data?.count ?? 0}
          pageSize={PAGE}
          pageIndex={Math.floor(offset / PAGE)}
          pageCount={Math.max(1, Math.ceil((list.data?.count ?? 0) / PAGE))}
          canPreviousPage={offset > 0}
          canNextPage={offset + PAGE < (list.data?.count ?? 0)}
          previousPage={() => setOffset(Math.max(0, offset - PAGE))}
          nextPage={() => setOffset(offset + PAGE)}
        />
      </Section>

      <VisitorDrawer id={selected} onClose={() => setSelected(null)} />
    </div>
  )
}

// No label: this page is reached from the Insights/Team landing page, Today and the page finder (the URL is unchanged).
const VisitorsPage = () => <AnalyticsDashboard records={<VisitorRecords />} />
export const config = defineRouteConfig({})
export default VisitorsPage
