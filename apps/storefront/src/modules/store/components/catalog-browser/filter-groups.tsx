"use client"

import { FacetKey, FacetOption, Filters } from "@lib/util/catalog-filters"
import { FEELINGS_AI_NOTE } from "@lib/util/feelings"
import { clsx as clx } from "clsx"
import { useEffect, useId, useRef, useState } from "react"

export type FacetOptions = Record<FacetKey, FacetOption[]>

const TITLES: Record<FacetKey, string> = {
  feeling: "Feeling",
  strain: "Strain type",
  category: "Category",
  tier: "Tier",
  format: "Subcategory",
  brand: "Brand",
  potency: "Potency",
}

/** Order of the groups (spec 3.10): sale, potency, strain, category, then the rest. */
const GROUP_ORDER: FacetKey[] = [
  "feeling",
  "potency",
  "strain",
  "category",
  "tier",
  "format",
  "brand",
]

const COLLAPSED_COUNT = 12

/**
 * Filter pill (spec 3.10): a label wrapping a visually hidden checkbox, so it
 * is keyboard and screen-reader native. 14px lowercase, padding 8/12, 1px
 * border, radius 8. Selected = filled with the text colour.
 */
const Pill = ({
  label,
  checked,
  disabled,
  onChange,
  testId,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
  testId?: string
}) => {
  const id = useId()
  return (
    <label
      htmlFor={id}
      className={clx(
        "relative inline-flex cursor-pointer",
        disabled && "cursor-not-allowed opacity-40",
      )}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="peer sr-only"
        data-testid={testId}
      />
      <span
        className={clx(
          "inline-flex min-h-11 min-w-11 items-center justify-center rounded-chip border px-3 py-2 text-micro uppercase tracking-[0.1em]",
          "border-hairline-strong bg-panel text-fg hover:border-hairline-strong",
          "peer-checked:border-hairline-strong peer-checked:bg-fg peer-checked:text-canvas",
          "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand",
        )}
      >
        {label}
      </span>
    </label>
  )
}

const Group = ({
  title,
  children,
  accent,
  mask,
  compact,
  selectedCount = 0,
}: {
  title: string
  children: React.ReactNode
  accent?: boolean
  mask?: boolean
  compact?: boolean
  selectedCount?: number
}) =>
  compact ? (
    <details
      className="rf-filter-dropdown"
      data-clarity-mask={mask ? "True" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.open = false
        event.currentTarget.querySelector("summary")?.focus()
      }}
    >
      <summary className="min-h-11 cursor-pointer rounded-btn border border-hairline-strong bg-panel-sunken px-3 py-3 text-body">
        {title}
        {selectedCount > 0 ? ` (${selectedCount})` : ""}
      </summary>
      <fieldset className="rf-filter-options">
        <legend className="sr-only">{title}</legend>
        <div className="flex flex-wrap gap-2">{children}</div>
      </fieldset>
    </details>
  ) : (
    <fieldset
      data-clarity-mask={mask ? "True" : undefined}
      className="mb-[21px] min-w-0"
    >
      <legend
        className={clx(
          "mb-3 font-display text-body font-bold uppercase",
          accent && "text-action-text",
        )}
      >
        {title}
      </legend>
      <div className="flex flex-wrap gap-x-4 gap-y-4">{children}</div>
    </fieldset>
  )

type FilterGroupsProps = {
  compact?: boolean
  filters: Filters
  facets: FacetOptions
  show: FacetKey[]
  onToggle: (key: FacetKey, value: string) => void
  onView: (on: boolean) => void
  onStock: (on: boolean) => void
  onPrice: (min: number | null, max: number | null) => void
  /** Offer the "sale items only" pill. */
  showSale: boolean
  aiFeelings?: boolean
}

export default function FilterGroups({
  compact,
  filters,
  facets,
  show,
  onToggle,
  onView,
  onStock,
  onPrice,
  showSale,
  aiFeelings,
}: FilterGroupsProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  return (
    <div
      className={compact ? "rf-filter-panel-grid" : "rf-filter-chip-groups"}
      data-testid="filter-groups"
    >
      {showSale && (
        <Group
          compact={compact}
          selectedCount={filters.view === "sale" ? 1 : 0}
          title="Sale"
          accent
        >
          <Pill
            label="view sale items only"
            checked={filters.view === "sale"}
            onChange={() => onView(filters.view !== "sale")}
            testId="filter-sale"
          />
        </Group>
      )}
      <Group
        compact={compact}
        selectedCount={filters.inStock ? 1 : 0}
        title="Availability"
      >
        <Pill
          label="in stock only"
          checked={filters.inStock}
          onChange={() => onStock(!filters.inStock)}
          testId="filter-in-stock"
        />
      </Group>

      {GROUP_ORDER.filter((k) => show.includes(k) && facets[k].length > 0).map(
        (key) => {
          const options = facets[key]
          const collapsible = options.length > COLLAPSED_COUNT + 2
          const open = expanded[key] || !collapsible
          const visible = open
            ? options
            : options.filter(
                (o, i) => i < COLLAPSED_COUNT || filters[key].includes(o.value),
              )
          return (
            <Group
              compact={compact}
              selectedCount={filters[key].length}
              key={key}
              title={TITLES[key]}
              mask={key === "feeling"}
            >
              {key === "feeling" && aiFeelings && (
                <p className="basis-full text-body text-fg-muted">
                  {FEELINGS_AI_NOTE}
                </p>
              )}
              {visible.map((option) => (
                <Pill
                  key={option.value}
                  label={option.label}
                  checked={filters[key].includes(option.value)}
                  disabled={
                    option.count === 0 && !filters[key].includes(option.value)
                  }
                  onChange={() => onToggle(key, option.value)}
                  testId={`filter-${key}-${option.value}`}
                />
              ))}
              {collapsible && (
                <button
                  type="button"
                  onClick={() => setExpanded((e) => ({ ...e, [key]: !open }))}
                  aria-expanded={open}
                  className="min-h-11 px-1 py-2 text-body underline underline-offset-4 hover:no-underline"
                >
                  {open ? "Show fewer" : `Show all ${options.length}`}
                </button>
              )}
            </Group>
          )
        },
      )}

      <Group
        compact={compact}
        selectedCount={
          filters.minPrice !== null || filters.maxPrice !== null ? 1 : 0
        }
        title="Price"
      >
        <PriceRange
          min={filters.minPrice}
          max={filters.maxPrice}
          onChange={onPrice}
        />
      </Group>
    </div>
  )
}

const PriceRange = ({
  min,
  max,
  onChange,
}: {
  min: number | null
  max: number | null
  onChange: (min: number | null, max: number | null) => void
}) => {
  const minId = useId()
  const maxId = useId()
  // Local text state, committed after a short pause so typing never fights the URL.
  const [minText, setMinText] = useState(min === null ? "" : String(min))
  const [maxText, setMaxText] = useState(max === null ? "" : String(max))
  const timer = useRef<number | undefined>(undefined)

  // Follow the URL when it changes elsewhere (Clear filters, a shared link).
  useEffect(() => {
    setMinText((t) => (parse(t) === min ? t : min === null ? "" : String(min)))
    setMaxText((t) => (parse(t) === max ? t : max === null ? "" : String(max)))
  }, [min, max])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const push = (nextMin: string, nextMax: string) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(
      () => onChange(parse(nextMin), parse(nextMax)),
      350,
    )
  }

  const field =
    "min-h-btn-md w-24 rounded-btn border border-hairline-strong bg-panel-sunken px-3 text-base text-fg focus:border-hairline-strong"
  return (
    <div className="flex items-center gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={minId} className="font-mono text-micro text-fg-muted">
          Min $
        </label>
        <input
          id={minId}
          type="number"
          inputMode="decimal"
          min={0}
          value={minText}
          onChange={(e) => {
            setMinText(e.target.value)
            push(e.target.value, maxText)
          }}
          className={field}
          data-testid="filter-price-min"
        />
      </div>
      <span aria-hidden className="mt-5 text-fg-muted">
        to
      </span>
      <div className="flex flex-col gap-1">
        <label htmlFor={maxId} className="font-mono text-micro text-fg-muted">
          Max $
        </label>
        <input
          id={maxId}
          type="number"
          inputMode="decimal"
          min={0}
          value={maxText}
          onChange={(e) => {
            setMaxText(e.target.value)
            push(minText, e.target.value)
          }}
          className={field}
          data-testid="filter-price-max"
        />
      </div>
    </div>
  )
}

const parse = (v: string) => {
  if (v === "") return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}
