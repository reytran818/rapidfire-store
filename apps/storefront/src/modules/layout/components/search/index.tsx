"use client"

import { SEARCH_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import { searchPanel, overlayShell } from "@lib/performance/overlay-loaders"
import Overlay from "@modules/common/components/overlay"
import { clsx as clx } from "clsx"
import { SearchIcon } from "@modules/design/components/icons"
import ClarityMask from "@modules/tracking/clarity-mask"
import dynamic from "next/dynamic"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useState } from "react"

type QuickLink = { label: string; href: string }
const SearchPanel = dynamic(searchPanel.draw as typeof searchPanel.load, { ssr: false })
const warm = () => {
  searchPanel.warm()
  overlayShell.warm()
}

const Search = ({
  quickLinks,
  className,
}: {
  quickLinks: QuickLink[]
  className?: string
}) => {
  const overlay = useUrlOverlay()
  const isOpen = useSearchParams().get(SEARCH_PARAM) === "1"
  const [hasResults, setHasResults] = useState(false)
  const close = () => overlay.close(SEARCH_PARAM)

  return (
    <>
      <button
        type="button"
        onPointerEnter={warm}
        onFocus={warm}
        onPointerDown={warm}
        onClick={() => {
          warm()
          overlay.open(SEARCH_PARAM, "1")
        }}
        aria-label="Search"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        className={clx(
          "rf-header-btn flex min-h-11 min-w-11 items-center justify-center rounded-full",
          className
        )}
        data-testid="nav-search-button"
      >
        <SearchIcon size={26} />
      </button>

      <Overlay
        open={isOpen}
        onClose={close}
        variant="top"
        bare
        label="Search"
        data-testid="search-drawer"
        className={clx(
          "h-dvh small:h-[640px]",
          hasResults && "small:h-dvh"
        )}
      >
        <ClarityMask>
          <SearchPanel
            onClose={close}
            quickLinks={quickLinks}
            onResults={setHasResults}
          />
        </ClarityMask>
      </Overlay>
    </>
  )
}

export default Search
