import { defineRouteConfig } from "@medusajs/admin-sdk"
import { isRefusal } from "../../lib/refusal"
import { Calendar } from "@medusajs/icons"
import { Container, Heading, Skeleton, Text } from "@medusajs/ui"
import { useMemo } from "react"
import { PageCards } from "../../components/nav/page-cards"
import { PageFinder } from "../../components/nav/page-finder"
import { NextUpList, TodayTile, TileSkeleton, type TileProps } from "../../components/nav/today-parts"
import { allowed, ageLabel, TILE_PERMISSIONS, buildNextUp, cashAppTone, deadlineTone, emailTone, groupedPages, packTone, stockTone, todayLabel } from "../../lib/nav-model"
import { useStaffMe } from "../../lib/staff-api"
import { money } from "../../lib/inventory-api"
import { useTodayData } from "../../lib/today-api"

type Q = { data: unknown; isError: boolean; error?: unknown; refetch: () => unknown }
// A refused (403) number is not retried: asking again cannot change the answer.
const retryOf = (q: Q) => (isRefusal(q.error) ? undefined : () => q.refetch())
// A tile with no answer yet (or a query still waiting for the role) is a skeleton, never a made-up zero.
const stateOf = (q: Q): TileProps["state"] => (q.isError ? "error" : q.data === undefined ? "loading" : "ready")

const Stat = ({ label, value, note }: { label: string; value: string; note: string }) => (
  <div className="bg-ui-bg-base border-ui-border-base flex min-h-[4.5rem] flex-col justify-center gap-y-0.5 rounded-lg border px-4 py-3">
    <span className="txt-compact-small text-ui-fg-subtle">{label}</span>
    <span className="text-ui-fg-base text-xl font-semibold tabular-nums">{value}</span>
    <span className="txt-compact-xsmall text-ui-fg-subtle">{note}</span>
  </div>
)

const TodayPage = () => {
  const me = useStaffMe()
  const permissions = me.data?.permissions ?? null
  const d = useTodayData(permissions)
  const date = useMemo(() => todayLabel(), [])
  const groups = groupedPages(permissions)
  const next = buildNextUp(d.nextUpInput)

  const tiles: Array<TileProps & { key: string }> = []
  if (allowed(permissions, TILE_PERMISSIONS.cashApp)) {
    const c = d.cashApp.data
    tiles.push({
      key: "cashapp",
      label: "Unpaid Cash App",
      path: "/cashapp-payments",
      state: stateOf(d.cashApp),
      onRetry: retryOf(d.cashApp),
      tone: c ? cashAppTone(c.count, c.oldestHours) : "neutral",
      value: c ? `${c.count}${c.atLeast ? "+" : ""}` : 0,
      detail: c && c.count > 0 ? `Oldest waiting ${ageLabel(c.oldestHours) || "a moment"}` : "All matched",
    })
  }
  if (allowed(permissions, TILE_PERMISSIONS.pack)) {
    const p = d.pack.data
    tiles.push({
      key: "pack",
      label: "Paid, ready to pack",
      path: "/packing-list",
      state: stateOf(d.pack),
      onRetry: retryOf(d.pack),
      tone: p ? packTone(p.count, p.oldestHours) : "neutral",
      value: p?.count ?? 0,
      detail: p && p.count > 0 ? `Oldest paid ${ageLabel(p.oldestHours) || "just now"} ago` : "Nothing to pack",
    })
  }
  if (allowed(permissions, TILE_PERMISSIONS.stock)) {
    const s = d.stock.data
    tiles.push({
      key: "stock",
      label: "Low or out of stock",
      path: "/low-stock",
      state: stateOf(d.stock),
      onRetry: retryOf(d.stock),
      tone: s ? stockTone(s.out, s.low) : "neutral",
      value: s ? s.out + s.low : 0,
      detail: s && s.out + s.low > 0 ? `${s.out} out · ${s.low} running low` : "Everything above its alert level",
    })
  }
  if (allowed(permissions, TILE_PERMISSIONS.emails)) {
    const e = d.emails.data
    tiles.push({
      key: "emails",
      label: "Failed emails",
      path: "/email-log",
      state: stateOf(d.emails),
      onRetry: retryOf(d.emails),
      tone: e ? emailTone(e.failed) : "neutral",
      value: e?.failed ?? 0,
      detail: e && e.failed > 0 ? "Open to retry them" : "All sent",
    })
  }

  if (allowed(permissions, TILE_PERMISSIONS.deadlines)) {
    const x = d.deadlines.data
    tiles.push({
      key: "deadlines",
      label: "Deadlines",
      path: "/compliance-dates",
      state: stateOf(d.deadlines),
      onRetry: retryOf(d.deadlines),
      tone: x ? deadlineTone(x.overdue, x.dueSoon) : "neutral",
      value: x ? x.overdue + x.dueSoon : 0,
      detail: x && x.overdue + x.dueSoon > 0 ? `${x.overdue} overdue · ${x.dueSoon} due soon` : "Nothing due soon",
    })
  }

  const loadingNext = tiles.some((t) => t.state === "loading")
  const anyError = tiles.some((t) => t.state === "error")
  const sales = d.sales.data

  return (
    <div className="flex flex-col gap-y-6">
      <Container className="flex flex-col gap-y-5 p-6">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="flex flex-col gap-y-0.5">
            <Heading level="h1">Today</Heading>
            <Text size="small" className="text-ui-fg-subtle">{date} · Los Angeles time</Text>
          </div>
          <PageFinder permissions={permissions} />
        </div>

        {me.isError ? (
          <Text className="text-ui-fg-error">Could not check what your role may see. Reload the page to try again.</Text>
        ) : me.isLoading ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true" aria-label="Loading today's numbers">
            {[0, 1, 2, 3].map((i) => <TileSkeleton key={i} />)}
          </div>
        ) : tiles.length > 0 ? (
          <section aria-label="Needs action now" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {tiles.map(({ key, ...t }) => <TodayTile key={key} {...t} />)}
          </section>
        ) : (
          <Text className="text-ui-fg-subtle">Your role has no live counts. Use the pages below.</Text>
        )}

        {!me.isError && tiles.length > 0 && (
          <section aria-labelledby="next-up" className="flex flex-col gap-y-3">
            <Heading level="h2" id="next-up">Next up</Heading>
            <NextUpList rows={next.rows} total={next.total} approximate={next.approximate} loading={loadingNext} anyError={anyError} />
          </section>
        )}

        {!me.isError && allowed(permissions, TILE_PERMISSIONS.sales) && (
          <section aria-labelledby="numbers" className="flex flex-col gap-y-3">
            <Heading level="h2" id="numbers">Sales</Heading>
            {d.sales.data === undefined && !d.sales.isError ? (
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-hidden="true">
                {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[4.5rem] w-full" />)}
              </div>
            ) : d.sales.isError || !sales ? (
              <Text size="small" className="text-ui-fg-error">Could not load sales. Open the Sales report instead.</Text>
            ) : (
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                <Stat label="Sales today" value={money(sales.today.cents)} note="paid orders, net of refunds" />
                <Stat label="Orders today" value={String(sales.today.orders)} note="paid, not canceled" />
                <Stat label="Sales, last 7 days" value={money(sales.week.cents)} note="paid orders, net of refunds" />
                <Stat label="Orders, last 7 days" value={String(sales.week.orders)} note="paid, not canceled" />
              </div>
            )}
          </section>
        )}
      </Container>

      {groups.length > 0 && (
        <Container className="flex flex-col gap-y-6 p-6">
          <Heading level="h2">All pages</Heading>
          {groups.map((g) => <PageCards key={g.id} group={g} headingLevel="h3" />)}
        </Container>
      )}
    </div>
  )
}

export const config = defineRouteConfig({ label: "Today", icon: Calendar, rank: 0 })
export default TodayPage
