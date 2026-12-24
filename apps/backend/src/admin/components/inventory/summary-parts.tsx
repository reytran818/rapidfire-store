import { Container, Text } from "@medusajs/ui"
import type { ReactNode } from "react"
import { money, type Summary } from "../../lib/inventory-api"

export const Tile = ({ label, value, detail, href }: { label: string; value: ReactNode; detail?: ReactNode; href?: string }) => {
  const body = (
    <div className="flex h-full flex-col gap-y-1 px-5 py-4">
      <Text size="small" leading="compact" className="text-ui-fg-subtle">{label}</Text>
      <span className="text-ui-fg-base text-2xl font-semibold tabular-nums">{value}</span>
      {detail && <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">{detail}</Text>}
    </div>
  )
  return (
    <Container className="p-0">
      {href ? (
        <a href={href} className="block h-full rounded-lg hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus outline-none">{body}</a>
      ) : (
        body
      )}
    </Container>
  )
}

/** The two-line honesty note under every revenue number. */
export const countedNote = (s: Summary) => {
  const parts: string[] = []
  if (s.options.include_legacy && s.by_origin.imported.orders > 0) {
    parts.push(`${s.by_origin.imported.orders} imported from the previous app (${money(s.by_origin.imported.cents)})`)
  }
  if (s.excluded.testers > 0) parts.push(`${s.excluded.testers} tester order(s) left out`)
  if (!s.options.include_legacy && s.excluded.imported > 0) parts.push(`${s.excluded.imported} imported order(s) left out`)
  return parts.join(" · ")
}

export const RevenueTiles = ({ s }: { s: Summary }) => (
  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
    <Tile label="Revenue (paid orders)" value={money(s.counted.revenue_cents)} detail={s.counted.refunded_cents ? `${money(s.counted.gross_cents)} before ${money(s.counted.refunded_cents)} refunded` : countedNote(s) || undefined} />
    <Tile label="Paid orders" value={s.counted.orders} detail={countedNote(s) || undefined} />
    <Tile label="Average order" value={money(s.counted.aov_cents)} detail="revenue divided by paid orders" />
    <Tile
      label="Awaiting payment"
      value={s.unpaid.orders}
      detail={`${money(s.unpaid.cents)}${s.unpaid.cash_app_orders ? ` · Cash App ${s.unpaid.cash_app_orders} (${money(s.unpaid.cash_app_cents)})` : ""}`}
      href="/app/cashapp-payments"
    />
  </div>
)
