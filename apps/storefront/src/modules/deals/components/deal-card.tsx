"use client"

import type { DealView } from "@lib/data/deals"
import ActionButton from "@modules/design/components/action-button"
import { lazy, Suspense, type ReactNode, useLayoutEffect, useRef, useState } from "react"
import type { DealBuilderSlots } from "./deal-builder"

const DealBuilder = lazy(() => import("./deal-builder"))

export default function DealCard({
  deal,
  countryCode,
  details,
  sizes,
  photos,
  buildAccent,
  slots,
}: {
  deal: DealView
  countryCode: string
  details: ReactNode
  sizes: ReactNode
  photos: ReactNode
  buildAccent: ReactNode
  slots: DealBuilderSlots
}) {
  const [open, setOpen] = useState(false)
  const heading = useRef<HTMLDivElement>(null)
  const panelId = `deal-panel-${deal.id}`

  useLayoutEffect(() => {
    if (open) heading.current?.scrollIntoView({ block: "start", behavior: "instant" })
  }, [open])

  return (
    <>
      <div
        ref={heading}
        className="rf-deal-v2-card-heading"
        data-open={open || undefined}
        data-preview={!!photos || undefined}
        data-rf-accent="section"
      >
        {!open && photos}
        {details}
        {!open && sizes}
        <ActionButton
          variant={open ? "outline" : "ghost"}
          className="rf-deal-v2-toggle"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls={panelId}
          trailing={!open && buildAccent}
          data-testid="deal-toggle"
        >
          {open ? "Close bundle" : "Start a bundle"}
        </ActionButton>
      </div>
      <div id={panelId} hidden={!open}>
        {open && (
          <Suspense fallback={slots.skeleton}>
            <DealBuilder deal={deal} countryCode={countryCode} slots={slots} />
          </Suspense>
        )}
      </div>
    </>
  )
}
