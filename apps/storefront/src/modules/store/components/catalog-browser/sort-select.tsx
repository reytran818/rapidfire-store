"use client"

import { createIntentLoader } from "@lib/performance/intent-loader"
import { SORT_OPTIONS, type SortKey } from "@lib/util/catalog-filters"
import { ChevronDownIcon } from "@modules/design/components/icons"
import dynamic from "next/dynamic"
import { useRef, useState } from "react"

const menu = createIntentLoader(() => import("./sort-menu"))
const SortMenu = dynamic(menu.load, { ssr: false })

export type SortSelectProps = {
  value: SortKey
  onChange: (value: SortKey) => void
  options?: { value: SortKey; label: string }[]
}

/** The exact existing trigger is eager; the listbox implementation loads on intent. */
export default function SortSelect(props: SortSelectProps) {
  const requested = useRef(false)
  const [opened, setOpened] = useState(false)
  const [ready, setReady] = useState(false)
  const options = props.options ?? SORT_OPTIONS
  const current = options.find((option) => option.value === props.value) ?? options[0]
  const open = () => {
    requested.current = true
    setOpened(true)
    void menu.load().then(() => {
      if (requested.current) setReady(true)
    }).catch(() => setOpened(false))
  }
  // Keep the original trigger in place while loading, so its focus and geometry stay stable.
  return ready ? <SortMenu {...props} initialOpen /> : (
    <div className="relative w-[210px] shrink-0">
      <button
        type="button"
        aria-label={`Sort: ${current.label}`}
        aria-haspopup="listbox"
        aria-expanded={false}
        aria-busy={opened || undefined}
        onPointerEnter={menu.warm}
        onFocus={menu.warm}
        onPointerDown={menu.warm}
        onClick={open}
        onBlur={() => {
          requested.current = false
          setOpened(false)
        }}
        onKeyDown={(event) => {
          if (["ArrowDown", "ArrowUp"].includes(event.key)) {
            event.preventDefault()
            open()
          }
        }}
        className="flex min-h-[3.125rem] w-full items-center justify-between rounded-btn border border-hairline-strong bg-panel-sunken pl-3.5 pr-3 text-body text-fg"
        data-testid="sort-select"
      >
        <span className="truncate">{current.label}</span>
        <ChevronDownIcon size={18} />
      </button>
    </div>
  )
}
