"use client"

import { useEffect, useRef } from "react"
import { Listbox, ListboxButton, ListboxOption, ListboxOptions } from "@headlessui/react"
import { SORT_OPTIONS, SortKey } from "@lib/util/catalog-filters"
import { clsx as clx } from "clsx"
import { ChevronDownIcon } from "@modules/design/components/icons"

/**
 * Custom sort dropdown (spec 3.10): 210x50 trigger, 1px border, radius 8,
 * menu directly below with the selected option filled. Built on Headless UI's
 * Listbox, so it has the listbox role, arrow keys, Escape and type-ahead that
 * the reference's version lacks.
 */
export default function SortMenu({
  value,
  onChange,
  options = SORT_OPTIONS,
  initialOpen = false,
}: {
  value: SortKey
  onChange: (value: SortKey) => void
  options?: { value: SortKey; label: string }[]
  initialOpen?: boolean
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const didOpen = useRef(false)
  useEffect(() => {
    if (!initialOpen || didOpen.current) return
    didOpen.current = true
    trigger.current?.focus()
    trigger.current?.click()
  }, [initialOpen])
  const current = options.find((o) => o.value === value) ?? options[0]
  return (
    <Listbox value={value} onChange={onChange}>
      <div className="relative w-[210px] shrink-0">
        <ListboxButton
          ref={trigger}
          aria-label={`Sort: ${current.label}`}
          className="flex min-h-[3.125rem] w-full items-center justify-between rounded-btn border border-hairline-strong bg-panel-sunken pl-3.5 pr-3 text-body text-fg"
          data-testid="sort-select"
        >
          <span className="truncate">{current.label}</span>
          <ChevronDownIcon size={18} />
        </ListboxButton>
        <ListboxOptions
          className="absolute right-0 top-full z-arrow w-full overflow-hidden rounded-b-btn border border-t-0 border-hairline-strong bg-panel-raised focus:outline-none"
        >
          {options.map((o) => (
            <ListboxOption
              key={o.value}
              value={o.value}
              className={clx(
                "flex min-h-12 cursor-pointer items-center border-t border-hairline px-3.5 text-body first:border-t-0",
                "data-[focus]:bg-panel-sunken data-[selected]:bg-fg data-[selected]:text-canvas"
              )}
            >
              {o.label}
            </ListboxOption>
          ))}
        </ListboxOptions>
      </div>
    </Listbox>
  )
}
