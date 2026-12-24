import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ChartBar } from "@medusajs/icons"
import { Alert, Button, Container, Heading, Table, Text, Tooltip } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { formatValue, latestTwo, sparkSegments, STATUS_TEXT } from "../../../lib/reports/flywheel/format"
import { type FlywheelMetric, getFlywheel } from "../../lib/inventory-api"

const WEEKS = 8
const SKELETON_ROWS = 10

const Spark = ({ metric }: { metric: FlywheelMetric }) => {
  const segments = sparkSegments(metric.points, 96, 24)
  const summary = metric.points.map((p) => formatValue(metric.unit, p.value)).join(", ")
  if (segments.length === 0) return <Text size="small" className="text-ui-fg-subtle">-</Text>
  return (
    <svg width="104" height="32" viewBox="-4 -4 104 32" role="img" aria-label={`${metric.label}, oldest to newest week: ${summary}`}>
      {segments.map((s, i) =>
        s.includes(" ") ? (
          <polyline key={i} points={s} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-ui-fg-interactive" />
        ) : (
          <circle key={i} cx={s.split(",")[0]} cy={s.split(",")[1]} r="2" fill="currentColor" className="text-ui-fg-interactive" />
        )
      )}
    </svg>
  )
}

const Cell = ({ metric, which }: { metric: FlywheelMetric; which: "current" | "previous" }) => {
  const point = latestTwo(metric.points)[which]
  if (metric.status !== "ok" && (!point || point.value === null) && point?.reason === undefined) {
    return which === "current" ? <Text size="small" className="text-ui-fg-subtle">{STATUS_TEXT[metric.status]}</Text> : <Text size="small" className="text-ui-fg-subtle">-</Text>
  }
  if (point?.reason === "not_kept") return <Text size="small" className="text-ui-fg-subtle">Not kept</Text>
  if (point?.reason === "no_sends" && point.numerator !== null) {
    return (
      <div>
        <Text size="small" weight="plus">{point.numerator} left</Text>
        <Text size="xsmall" className="text-ui-fg-subtle">no emails sent, so no rate</Text>
      </div>
    )
  }
  if (!point || point.value === null) return <Text size="small" className="text-ui-fg-subtle">No data</Text>
  return (
    <div>
      <Text size="small" weight="plus">{formatValue(metric.unit, point.value)}</Text>
      {point.secondary !== null && <Text size="xsmall" className="text-ui-fg-subtle">p90 {formatValue(metric.unit, point.secondary)}</Text>}
      {point.denominator !== null && point.numerator !== null && (
        <Text size="xsmall" className="text-ui-fg-subtle">{point.numerator} of {point.denominator}</Text>
      )}
      {point.denominator !== null && point.numerator === null && <Text size="xsmall" className="text-ui-fg-subtle">{point.denominator} measured</Text>}
    </div>
  )
}

const FlywheelPage = () => {
  const { data, error, isLoading, isFetching, refetch } = useQuery({ queryKey: ["flywheel", WEEKS], queryFn: () => getFlywheel(WEEKS) })
  const current = data?.weeks.find((w) => w.current)
  const previous = data?.weeks[data.weeks.length - 2]

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Heading level="h1">Flywheel</Heading>
          <Button size="small" variant="secondary" onClick={() => refetch()} isLoading={isFetching}>Refresh</Button>
        </div>
        <Text size="small" className="text-ui-fg-subtle">
          The few numbers to review each week. Weeks run Monday to Sunday, Los Angeles time; "this week" is still running.
          Every number comes from store data (see the note below for what may lag); an empty week shows a dash, never a made-up value. Hover a name (or open
          "What this means") for its definition.
        </Text>
        {current && previous && (
          <Text size="xsmall" className="mt-1 text-ui-fg-subtle">This week: {current.from} to {current.to}. Last week: {previous.from} to {previous.to}.</Text>
        )}
      </Container>

      {error && <Alert variant="error">{(error as Error).message}</Alert>}
      {isLoading && (
        <Container className="overflow-x-auto p-0" aria-busy="true" aria-label="Loading the flywheel numbers">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Metric</Table.HeaderCell>
                <Table.HeaderCell>This week</Table.HeaderCell>
                <Table.HeaderCell>Last week</Table.HeaderCell>
                <Table.HeaderCell>{WEEKS}-week trend</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {Array.from({ length: SKELETON_ROWS }, (_, i) => (
                <Table.Row key={i}>
                  <Table.Cell className="align-top"><div className="h-12 w-40 animate-pulse rounded bg-ui-bg-component" /></Table.Cell>
                  <Table.Cell className="align-top"><div className="h-12 w-16 animate-pulse rounded bg-ui-bg-component" /></Table.Cell>
                  <Table.Cell className="align-top"><div className="h-12 w-16 animate-pulse rounded bg-ui-bg-component" /></Table.Cell>
                  <Table.Cell className="align-top"><div className="h-8 w-[104px] animate-pulse rounded bg-ui-bg-component" /></Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </Container>
      )}

      {data && (
        <Container className="overflow-x-auto p-0">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Metric</Table.HeaderCell>
                <Table.HeaderCell>This week</Table.HeaderCell>
                <Table.HeaderCell>Last week</Table.HeaderCell>
                <Table.HeaderCell>{data.weeks.length}-week trend</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {data.metrics.map((m) => (
                <Table.Row key={m.id}>
                  <Table.Cell className="align-top">
                    <Tooltip content={m.definition} maxWidth={320}>
                      <span tabIndex={0} className="cursor-help underline decoration-dotted">{m.label}</span>
                    </Tooltip>
                    {m.note && <Text size="xsmall" className="mt-1 text-ui-fg-subtle">{m.note}</Text>}
                    <details className="mt-1">
                      <summary className="cursor-pointer text-ui-fg-subtle txt-compact-xsmall">What this means</summary>
                      <Text size="xsmall" className="mt-1 max-w-xs text-ui-fg-subtle">{m.definition}</Text>
                    </details>
                  </Table.Cell>
                  <Table.Cell className="align-top"><Cell metric={m} which="current" /></Table.Cell>
                  <Table.Cell className="align-top"><Cell metric={m} which="previous" /></Table.Cell>
                  <Table.Cell className="align-top"><Spark metric={m} /></Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </Container>
      )}
      {data && (
        <Text size="xsmall" className="px-1 text-ui-fg-subtle">
          As of {new Date(data.as_of).toLocaleString()}. {data.lag_note} {data.restated_note}
        </Text>
      )}
    </div>
  )
}

export const config = defineRouteConfig({ label: "Flywheel", icon: ChartBar })

export default FlywheelPage
