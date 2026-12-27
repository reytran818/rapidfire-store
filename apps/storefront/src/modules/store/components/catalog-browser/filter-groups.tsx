"use client"

import { FacetKey, FacetOption, Filters } from "@lib/util/catalog-filters"
import { FEELINGS_AI_NOTE } from "@lib/util/feelings"
import { useEffect, useId, useRef, useState } from "react"

export type FacetOptions = Record<FacetKey, FacetOption[]>

const TITLES: Record<FacetKey, string> = {
  feeling: "Feeling",
  potency: "Potency",
  strain: "Strain type",
  category: "Category",
  tier: "Tier",
  format: "Product type",
  brand: "Brand",
}

const GROUP_ORDER = Object.keys(TITLES) as FacetKey[]
const COLLAPSED_COUNT = 12

/** The label wraps the native checkbox so the whole pill is clickable. */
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
  return (
    <label className="rf-filter-pill">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="sr-only"
        data-testid={testId}
      />
      <span>{label}</span>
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
      <summary>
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
    >
      <legend className={accent ? "text-action-text" : undefined}>{title}</legend>
      <div>{children}</div>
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
            label="On sale"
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
          label="In stock"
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
                  className="rf-filter-expand"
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

  const field = (id: string, label: string, value: string, update: (value: string) => void) => (
    <div>
      <label htmlFor={id}>{label} $</label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        min={0}
        value={value}
        onChange={(e) => update(e.target.value)}
        data-testid={`filter-price-${label.toLowerCase()}`}
      />
    </div>
  )
  return (
    <div className="rf-filter-price">
      {field(minId, "Min", minText, (value) => {
        setMinText(value)
        push(value, maxText)
      })}
      <span aria-hidden>to</span>
      {field(maxId, "Max", maxText, (value) => {
        setMaxText(value)
        push(minText, value)
      })}
    </div>
  )
}

const parse = (v: string) => {
  if (v === "") return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}
