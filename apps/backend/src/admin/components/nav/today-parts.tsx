import { Button, Skeleton, Text } from "@medusajs/ui"
import { Link } from "react-router-dom"
import type { ReactNode } from "react"
import { nextUpView, type NextUpRow, type Tone } from "../../lib/nav-model"

// Tone classes use the admin's own tag tokens (they flip with the light/dark theme). Colour is never the only signal:
// every tone also has words ("Needs action", "Soon").
const TONE: Record<Tone, { box: string; word: string }> = {
  red: { box: "bg-ui-tag-red-bg border-ui-tag-red-border", word: "Needs action" },
  amber: { box: "bg-ui-tag-orange-bg border-ui-tag-orange-border", word: "Soon" },
  neutral: { box: "bg-ui-bg-base border-ui-border-base", word: "" },
}
const TONE_TEXT: Record<Tone, string> = { red: "text-ui-tag-red-text", amber: "text-ui-tag-orange-text", neutral: "text-ui-fg-subtle" }

const TILE_BASE = "flex min-h-[7.5rem] flex-col justify-between gap-y-2 rounded-lg border px-4 py-3"

export const TileSkeleton = () => (
  <div className={`${TILE_BASE} bg-ui-bg-base border-ui-border-base`} aria-hidden="true">
    <Skeleton className="h-4 w-28" />
    <Skeleton className="h-8 w-16" />
    <Skeleton className="h-3 w-36" />
  </div>
)

export type TileProps = {
  label: string
  path: string
  tone: Tone
  value: ReactNode
  detail: string
  state: "loading" | "error" | "ready"
  onRetry?: () => void
}

export const TodayTile = ({ label, path, tone, value, detail, state, onRetry }: TileProps) => {
  if (state === "loading") return <TileSkeleton />
  if (state === "error") {
    return (
      <div className={`${TILE_BASE} bg-ui-bg-base border-ui-border-base`}>
        <Text size="small" leading="compact" className="text-ui-fg-subtle">{label}</Text>
        {onRetry ? (
          <>
            <Text size="small" className="text-ui-fg-error">Could not load this number.</Text>
            <Button size="small" variant="secondary" onClick={onRetry}>Try again</Button>
          </>
        ) : (
          <Text size="small" className="text-ui-fg-subtle">Your role cannot see this number.</Text>
        )}
      </div>
    )
  }
  const t = TONE[tone]
  return (
    <Link
      to={path}
      className={`${TILE_BASE} ${t.box} hover:brightness-95 focus-visible:shadow-borders-focus outline-none transition-fcolors`}
    >
      <span className="flex items-center justify-between gap-x-2">
        <span className="txt-compact-small-plus text-ui-fg-base">{label}</span>
        {t.word && <span className={`txt-compact-xsmall-plus ${TONE_TEXT[tone]}`}>{t.word}</span>}
      </span>
      <span className="text-ui-fg-base text-3xl font-semibold tabular-nums leading-none">{value}</span>
      <span className="txt-compact-small text-ui-fg-subtle">{detail}</span>
    </Link>
  )
}

type NextUpProps = { rows: NextUpRow[]; total: number; loading: boolean; anyError?: boolean; approximate?: boolean }

export const NextUpList = ({ rows, total, loading, anyError = false, approximate = false }: NextUpProps) => {
  const view = nextUpView(rows.length, loading, anyError)
  if (view === "loading") {
    return (
      <ul className="m-0 flex list-none flex-col gap-y-2 p-0" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="bg-ui-bg-base border-ui-border-base flex min-h-14 items-center justify-between rounded-lg border px-4 py-3">
            <Skeleton className="h-4 w-64" />
            <Skeleton className="h-8 w-28" />
          </li>
        ))}
      </ul>
    )
  }
  if (view === "incomplete") {
    // Never an all-clear while a source failed: the missing rows might be the urgent ones.
    return (
      <div className="bg-ui-bg-subtle flex min-h-14 flex-col justify-center rounded-lg px-4 py-3" role="status">
        <Text weight="plus">Some numbers could not load, so this list may be incomplete.</Text>
        <Text size="small" className="text-ui-fg-subtle">Use "Try again" on the tile above, or open the pages below.</Text>
      </div>
    )
  }
  if (rows.length === 0) {
    return (
      <div className="bg-ui-bg-subtle flex min-h-14 flex-col justify-center rounded-lg px-4 py-3">
        <Text weight="plus">Nothing needs you right now.</Text>
        <Text size="small" className="text-ui-fg-subtle">New work shows up here by itself; this page checks again every minute.</Text>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-y-2">
      <ul className="m-0 flex list-none flex-col gap-y-2 p-0">
        {rows.map((r) => (
          <li key={r.key} className="bg-ui-bg-base border-ui-border-base flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-4 py-2">
            <span className="flex min-w-0 flex-1 items-center gap-x-3" style={{ minWidth: "14rem" }}>
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${r.tone === "red" ? "bg-ui-tag-red-icon" : "bg-ui-tag-orange-icon"}`} />
              <span className="flex flex-col">
                <span className="txt-compact-medium-plus text-ui-fg-base">{r.title}</span>
                <span className="txt-compact-small text-ui-fg-subtle">{r.detail}</span>
              </span>
            </span>
            <Button size="small" variant="secondary" asChild>
              <Link to={r.path}>{r.action}</Link>
            </Button>
          </li>
        ))}
      </ul>
      {anyError && (
        <Text size="small" className="text-ui-fg-error">Some numbers could not load, so this list may be incomplete.</Text>
      )}
      {(total > rows.length || approximate) && (
        <Text size="small" className="text-ui-fg-subtle">Showing {rows.length} of {approximate ? "at least " : ""}{total}. Open a tile above to see them all.</Text>
      )}
    </div>
  )
}
