import { Container, Heading, Text } from "@medusajs/ui"
import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { trendOf, type Change } from "../../lib/dashboard-api"
import type { KpiCard } from "../../lib/dashboard-cards"

/** A dashboard card: title, optional action link and subtitle, then content. */
export const Panel = ({ title, subtitle, action, children, className = "" }: { title: string; subtitle?: ReactNode; action?: { label: string; to: string }; children: ReactNode; className?: string }) => (
  <Container className={`flex flex-col gap-y-4 px-5 py-4 ${className}`}>
    <div className="flex items-start justify-between gap-x-3">
      <div className="min-w-0">
        <Heading level="h2">{title}</Heading>
        {subtitle && <Text size="xsmall" className="text-ui-fg-subtle mt-0.5">{subtitle}</Text>}
      </div>
      {action && (
        <Link to={action.to} className="text-ui-fg-interactive-hover hover:underline txt-compact-small-plus shrink-0 rounded outline-none focus-visible:shadow-borders-focus">
          {action.label}
        </Link>
      )}
    </div>
    {children}
  </Container>
)

const ARROW: Record<string, string> = { up: "↑", down: "↓", flat: "→", new: "•" }

/** The change against the previous period, in colour AND words (never colour alone). */
export const Delta = ({ change, higherIsBetter = true }: { change: Change; higherIsBetter?: boolean }) => {
  const t = trendOf(change, higherIsBetter)
  const tone =
    t.good === null
      ? "bg-ui-tag-neutral-bg text-ui-tag-neutral-text border-ui-tag-neutral-border"
      : t.good
        ? "bg-ui-tag-green-bg text-ui-tag-green-text border-ui-tag-green-border"
        : "bg-ui-tag-red-bg text-ui-tag-red-text border-ui-tag-red-border"
  return (
    <span className={`txt-compact-xsmall-plus inline-flex items-center gap-x-1 rounded-md border px-1.5 py-0.5 tabular-nums ${tone}`}>
      <span aria-hidden>{ARROW[t.direction]}</span>
      <span>{t.text}</span>
      <span className="sr-only">compared with the previous period</span>
    </span>
  )
}

export const Kpi = ({ card }: { card: KpiCard }) => {
  const body = (
    <div className="flex h-full flex-col gap-y-2 px-5 py-4">
      <div className="flex items-center justify-between gap-x-2">
        <Text size="small" leading="compact" weight="plus" className="text-ui-fg-subtle">{card.label}</Text>
        {card.tone === "profit" && <span className="bg-ui-tag-green-icon size-2 rounded-full" aria-hidden />}
      </div>
      <span
        className={`text-[1.75rem] font-semibold leading-8 tracking-tight tabular-nums ${card.tone === "warning" ? "text-ui-fg-subtle text-xl leading-8" : "text-ui-fg-base"}`}
        title={card.exact}
      >
        {card.value}
      </span>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {card.change && <Delta change={card.change} higherIsBetter={card.higherIsBetter} />}
        {card.detail && <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">{card.detail}</Text>}
      </div>
    </div>
  )
  return (
    <Container className="p-0">
      {card.href ? (
        <Link to={card.href} className="hover:bg-ui-bg-base-hover block h-full rounded-lg outline-none focus-visible:shadow-borders-focus">
          {body}
        </Link>
      ) : (
        body
      )}
    </Container>
  )
}

export const Skeleton = ({ className = "" }: { className?: string }) => <div className={`bg-ui-bg-component animate-pulse rounded-md ${className}`} aria-hidden />

export const DashboardSkeleton = () => (
  <div className="flex flex-col gap-y-3" role="status" aria-label="Loading the dashboard">
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
      {Array.from({ length: 8 }, (_, i) => (
        <Container key={i} className="flex flex-col gap-y-3 px-5 py-4">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-4 w-20" />
        </Container>
      ))}
    </div>
    <Container className="px-5 py-4"><Skeleton className="h-60 w-full" /></Container>
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <Container className="px-5 py-4"><Skeleton className="h-48 w-full" /></Container>
      <Container className="px-5 py-4"><Skeleton className="h-48 w-full" /></Container>
    </div>
  </div>
)

/** Segmented control (tabs-like buttons with aria-pressed). */
export function Segmented<K extends string>({ label, options, value, onChange }: { label: string; options: ReadonlyArray<{ key: K; label: string }>; value: K; onChange: (k: K) => void }) {
  return (
    <div className="bg-ui-bg-subtle border-ui-border-base inline-flex flex-wrap gap-0.5 rounded-lg border p-0.5" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={value === o.key}
          onClick={() => onChange(o.key)}
          className={`txt-compact-small min-h-8 rounded-md px-2.5 outline-none focus-visible:shadow-borders-focus ${value === o.key ? "bg-ui-bg-base text-ui-fg-base shadow-elevation-card-rest font-medium" : "text-ui-fg-subtle hover:text-ui-fg-base"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
